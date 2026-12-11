package model

import (
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Activity eligibility is measured in CNY. CNY payments count directly and USD
// payments use the exchange rate under Settings → Pricing, so the activity
// keeps no rate table of its own. A payment in any other currency has no site
// rate to convert, so it is not valued rather than being guessed as USD.
func activityCNYRate(currency string) (float64, bool) {
	if currency == "CNY" {
		return 1, true
	}
	if currency != "" && currency != "USD" {
		return 0, false
	}
	rate := operation_setting.USDExchangeRate
	if math.IsNaN(rate) || math.IsInf(rate, 0) || rate <= 0 {
		return 0, false
	}
	return rate, true
}

// Freeze the monetary denomination independently of the credited wallet quota.
func (topUp *TopUp) SnapshotActivityPayment() {
	currency := strings.ToUpper(topUp.PaidCurrency)
	if currency == "" {
		switch topUp.PaymentProvider {
		case PaymentProviderAlipayF2F, PaymentProviderEpay:
			currency = "CNY"
		case PaymentProviderStripe, PaymentProviderWaffoPancake:
			currency = "USD"
		}
	}
	topUp.PaidCurrency = currency
	topUp.PaidCNYCents = 0
	topUp.PaidExchangeRate = ""
	rate, ok := activityCNYRate(currency)
	if !ok || math.IsNaN(topUp.Money) || math.IsInf(topUp.Money, 0) || topUp.Money <= 0 {
		return
	}
	topUp.PaidExchangeRate = decimal.NewFromFloat(rate).String()
	cents, err := common.WalletQuotaFromDecimalStrict(decimal.NewFromFloat(topUp.Money).Mul(decimal.NewFromFloat(rate)).Mul(decimal.NewFromInt(100)).Round(0))
	if err == nil {
		topUp.PaidCNYCents = int64(cents)
	}
}

// VerifiedActivityPayment is populated only from authenticated provider callbacks.
// The callback amount replaces the checkout estimate, including discounts.
type VerifiedActivityPayment struct {
	Major    string
	Minor    int64
	Currency string
}

func (topUp *TopUp) ApplyVerifiedActivityPayment(payments []VerifiedActivityPayment) {
	topUp.PaidCNYCents = 0
	if len(payments) != 1 {
		return
	}
	paid := payments[0]
	currency := strings.ToUpper(paid.Currency)
	topUp.PaidMinor = paid.Minor
	topUp.PaidAmount = paid.Major
	if paid.Major == "" {
		amount := decimal.NewFromInt(paid.Minor)
		if currency != "JPY" && currency != "KRW" && currency != "VND" {
			amount = amount.Div(decimal.NewFromInt(100))
		}
		topUp.PaidAmount = amount.String()
	}
	if currency != topUp.PaidCurrency {
		topUp.PaidExchangeRate = ""
	}
	topUp.PaidCurrency = currency
	if paid.Minor < 0 || paid.Minor > common.MaxWalletQuota {
		return
	}
	// Keep the checkout snapshot while the callback agrees with it, so an
	// administrator changing the site rate mid-payment cannot move the value.
	rate, err := decimal.NewFromString(topUp.PaidExchangeRate)
	if err != nil || !rate.IsPositive() {
		siteRate, ok := activityCNYRate(currency)
		if !ok {
			return
		}
		rate, err = decimal.NewFromFloat(siteRate), nil
	}
	if err != nil || !rate.IsPositive() {
		return
	}
	amount := decimal.NewFromInt(paid.Minor).Div(decimal.NewFromInt(100))
	if paid.Major != "" {
		amount, err = decimal.NewFromString(paid.Major)
		if err != nil || amount.IsNegative() {
			return
		}
	} else if currency == "JPY" || currency == "KRW" || currency == "VND" {
		amount = decimal.NewFromInt(paid.Minor)
	}
	cents, err := common.WalletQuotaFromDecimalStrict(amount.Mul(rate).Mul(decimal.NewFromInt(100)).Floor())
	if err == nil {
		topUp.PaidCNYCents = int64(cents)
	}
}

func creditActivityPayment(tx *gorm.DB, topUp *TopUp) error {
	if !activitySchemaReady.Load() {
		return nil
	}
	if topUp.PaidCNYCents <= 0 {
		// Legacy CNY providers have an unambiguous denomination.
		if topUp.PaymentProvider != PaymentProviderAlipayF2F && topUp.PaymentProvider != PaymentProviderEpay {
			return nil
		}
		topUp.SnapshotActivityPayment()
		if topUp.PaidCNYCents <= 0 {
			return nil
		}
	}
	var old ActivityPayment
	err := tx.First(&old, topUp.Id).Error
	if err == nil {
		return nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	var config ActivityConfig
	err = tx.First(&config, 1).Error
	if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
		return err
	}
	completedAt := topUp.CompleteTime
	if completedAt == 0 {
		completedAt = time.Now().Unix()
	}
	payment := ActivityPayment{TopUpID: topUp.Id, UserID: topUp.UserId, PaidCents: topUp.PaidCNYCents, CompletedAt: completedAt}
	account, err := activityAccount(tx, topUp.UserId)
	if err != nil {
		return err
	}
	if !account.Eligible {
		account.EligibilityDate = ""
	}
	if config.Enabled && completedAt >= config.EnabledAt && account.participantGroup {
		payment.RewardedCents = payment.PaidCents
		total := account.PointRemainder + payment.PaidCents
		account.PointRemainder = total % 10
		if err = activityChange(tx, account, "points", total/10, "recharge", fmt.Sprint(topUp.Id)); err != nil {
			return err
		}
	} else if err = tx.Save(account).Error; err != nil {
		return err
	}
	return tx.Create(&payment).Error
}

func BackfillActivityPayments() error {
	var lastID int
	for {
		var orders []TopUp
		if err := DB.Where("id > ? AND complete_time >= ? AND status = ?", lastID, time.Now().Add(-7*24*time.Hour).Unix(), common.TopUpStatusSuccess).Order("id").Limit(200).Find(&orders).Error; err != nil {
			return err
		}
		if len(orders) == 0 {
			return nil
		}
		payments := []ActivityPayment{}
		for _, order := range orders {
			lastID = order.Id
			if order.PaidCNYCents == 0 {
				if order.PaymentProvider != PaymentProviderAlipayF2F && order.PaymentProvider != PaymentProviderEpay {
					continue
				}
				order.SnapshotActivityPayment()
			}
			if order.PaidCNYCents > 0 {
				payments = append(payments, ActivityPayment{TopUpID: order.Id, UserID: order.UserId, PaidCents: order.PaidCNYCents, CompletedAt: order.CompleteTime})
			}
		}
		if len(payments) > 0 {
			if err := DB.Clauses(clause.OnConflict{DoNothing: true}).Create(&payments).Error; err != nil {
				return err
			}
		}
	}
}

// Refund amount is cumulative, making duplicate administrative/provider reports
// harmless. This adjusts activity rewards only, after the payment was refunded.
func RecordActivityPaymentRefund(topUpID int, refundedCents int64, operatorID int) error {
	var initial ActivityPayment
	if err := DB.First(&initial, topUpID).Error; err != nil {
		return err
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		account, err := activityAccount(tx, initial.UserID)
		if err != nil {
			return err
		}
		var payment ActivityPayment
		if err := lockForUpdate(tx).First(&payment, topUpID).Error; err != nil {
			return err
		}
		if refundedCents < payment.RefundedCents || refundedCents > payment.PaidCents {
			return common.NewMessage("Invalid refund amount")
		}
		if refundedCents == payment.RefundedCents {
			return nil
		}
		delta := refundedCents - payment.RefundedCents
		if payment.RewardedCents > 0 {
			remaining := account.PointRemainder - delta
			points := remaining / 10
			if remaining < 0 && remaining%10 != 0 {
				points--
			}
			account.PointRemainder = remaining - points*10
			if err = activityChange(tx, account, "points", points, "recharge_refund", fmt.Sprintf("%d/%d", topUpID, operatorID)); err != nil {
				return err
			}
		}
		payment.RefundedCents = refundedCents
		return tx.Save(&payment).Error
	})
}
