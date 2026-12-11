package model

import (
	"math"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

// ActivityWalletCredit records eligibility-only credits, separate from paid
// orders so that they cannot grant recharge points or enter payment refunds.
type ActivityWalletCredit struct {
	ID          int64 `gorm:"primaryKey"`
	UserID      int   `gorm:"index:idx_activity_wallet_credit_user_time,priority:1"`
	Cents       int64
	Source      string `gorm:"size:20"`
	CompletedAt int64  `gorm:"index:idx_activity_wallet_credit_user_time,priority:2"`
}

// Call after writing the wallet credit, with the user's wallet row still
// locked. This keeps a failed eligibility snapshot ordered with the credit.
func recordActivityWalletCredit(tx *gorm.DB, userID int, quota int64, source string, completedAt int64) error {
	if quota <= 0 || !activitySchemaReady.Load() {
		return nil
	}
	rate, ok := activityCNYRate("USD")
	if !ok || !(common.QuotaPerUnit > 0) || math.IsInf(common.QuotaPerUnit, 0) {
		return nil
	}
	// Value wallet units in CNY independently of the display and gateway rates.
	// Round down to whole cents so a credit never qualifies above its value.
	cents, _ := decimal.NewFromInt(quota).Mul(decimal.NewFromFloat(rate)).Shift(2).
		QuoRem(decimal.NewFromFloat(common.QuotaPerUnit), 0)
	if !cents.IsPositive() {
		return nil
	}
	// Keep credit totals in the same safe range as the display and payment ledger.
	amount := decimal.Min(cents, decimal.NewFromInt(int64(common.MaxWalletQuota))).IntPart()
	if err := tx.Create(&ActivityWalletCredit{UserID: userID, Cents: amount, Source: source, CompletedAt: completedAt}).Error; err != nil {
		return err
	}
	return tx.Model(&ActivityAccount{}).Where("user_id = ? AND eligible = ? AND eligibility_date = ?",
		userID, false, time.Unix(completedAt, 0).In(activityZone).Format("2006-01-02")).
		Updates(map[string]any{"eligibility_date": "", "eligibility_cents": nil}).Error
}
