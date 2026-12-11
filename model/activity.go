package model

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"math/big"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var activityZone = time.FixedZone("Asia/Shanghai", 8*3600)
var activitySchemaReady atomic.Bool
var activityStarted atomic.Bool

// Published to the web console as "rules" so the interface never repeats them.
const (
	ActivityCheckinCycle    = 7
	ActivityCheckinMin      = 40
	ActivityCheckinMax      = 100
	ActivityCheckinBonusMin = 160
	ActivityCheckinBonusMax = 400
	ActivityDrawCost        = 100
	ActivityDrawLimit       = 10
	ActivityBatchSize       = 10
	ActivityPityAfter       = 50
	ActivityPointsPerCNY    = 10
	// The same threshold the participation check uses, in CNY cents.
	ActivityEligibilityCents   = 1000
	ActivityParticipantGroup   = "default"
	ActivityGroupMessage       = "Only users in the default account group can participate in activities"
	ActivityEligibilityMessage = "Add at least CNY 10 in eligible wallet funding in the last 7 days to participate"
)

// Monetary and reward values use integers. Configuration freezes the number of
// quota units in one displayed balance unit when the activity is first enabled.
type ActivityConfig struct {
	ID              int    `json:"id" gorm:"primaryKey"`
	Enabled         bool   `json:"enabled"`
	DrawEnabled     bool   `json:"draw_enabled"`
	ShopEnabled     bool   `json:"shop_enabled"`
	CheckinPaused   bool   `json:"checkin_paused"`
	BudgetBalance   int64  `json:"budget_balance"`
	BudgetPoints    int64  `json:"budget_points"`
	BudgetCoins     int64  `json:"budget_coins"`
	EnabledAt       int64  `json:"enabled_at"`
	QuotaPerBalance int64  `json:"quota_per_balance"`
	Version         int64  `json:"version"`
	Weights         string `json:"weights" gorm:"type:text"`
	Contact         string `json:"contact" gorm:"type:text"`
}

type ActivityAccount struct {
	// Read from the locked user row for this transaction, never from a daily eligibility cache.
	participantGroup bool
	CheckinReward    int64  `json:"checkin_reward" gorm:"-"`
	UserID           int    `json:"user_id" gorm:"primaryKey"`
	Points           int64  `json:"points"`
	Coins            int64  `json:"coins"`
	PointRemainder   int64  `json:"-"`
	LastCheckin      string `json:"last_checkin" gorm:"size:10"`
	Streak           int    `json:"streak"`
	DrawDate         string `json:"draw_date" gorm:"size:10"`
	DrawCount        int    `json:"draw_count"`
	Pity             int    `json:"pity"`
	EligibilityDate  string `json:"eligibility_date" gorm:"size:10"`
	Eligible         bool   `json:"eligible"`
	EligibilityCents *int64 `json:"eligibility_cents"`
}

type ActivityEntry struct {
	ID        int64  `json:"id" gorm:"primaryKey"`
	UserID    int    `json:"user_id" gorm:"index:idx_activity_user_id,priority:1"`
	Asset     string `json:"asset" gorm:"size:16"`
	Delta     int64  `json:"delta"`
	Balance   int64  `json:"balance"`
	Source    string `json:"source" gorm:"size:32"`
	Reference string `json:"reference" gorm:"size:100;index"`
	CreatedAt int64  `json:"created_at" gorm:"index:idx_activity_user_id,priority:2;index:idx_activity_entry_time"`
}

type ActivityDraw struct {
	ID          int64  `json:"id" gorm:"primaryKey"`
	UserID      int    `json:"user_id" gorm:"uniqueIndex:idx_activity_draw_request,priority:1;index"`
	RequestKey  string `json:"request_key" gorm:"size:64;uniqueIndex:idx_activity_draw_request,priority:2"`
	Prize       string `json:"prize" gorm:"size:32"`
	Amount      int64  `json:"amount"`
	Quota       int    `json:"quota"`
	Guaranteed  bool   `json:"guaranteed"`
	PoolWeights string `json:"pool_weights" gorm:"size:256"`
	PoolVersion int64  `json:"pool_version"`
	CreatedAt   int64  `json:"created_at" gorm:"index"`
}

type ActivityPayment struct {
	TopUpID       int   `json:"top_up_id" gorm:"primaryKey"`
	UserID        int   `json:"user_id" gorm:"index:idx_activity_payment_user_time,priority:1"`
	PaidCents     int64 `json:"paid_cents"`
	RefundedCents int64 `json:"refunded_cents"`
	RewardedCents int64 `json:"rewarded_cents"`
	CompletedAt   int64 `json:"completed_at" gorm:"index:idx_activity_payment_user_time,priority:2"`
}

type ActivityPrize struct {
	Key    string `json:"key"`
	Asset  string `json:"asset"`
	Min    int64  `json:"min"`
	Max    int64  `json:"max"`
	Weight int    `json:"weight"`
}

func ActivityPrizes() []ActivityPrize {
	return []ActivityPrize{
		{"none", "points", 0, 0, 1450}, {"points50", "points", 50, 50, 3700},
		{"points100", "points", 100, 100, 1800}, {"points200", "points", 200, 200, 200},
		{"coins_small", "coins", 1, 5, 2400}, {"coins_medium", "coins", 6, 10, 130},
		{"coins_large", "coins", 11, 20, 19}, {"balance01", "balance", 1, 1, 200},
		{"balance1", "balance", 10, 10, 100}, {"balance10", "balance", 100, 100, 1},
	}
}

func GetActivityConfig() (ActivityConfig, error) {
	var config ActivityConfig
	err := DB.First(&config, 1).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		config = ActivityConfig{ID: 1, Version: 1, DrawEnabled: true, ShopEnabled: true}
		weights := make([]int, 0, 10)
		for _, prize := range ActivityPrizes() {
			weights = append(weights, prize.Weight)
		}
		data, _ := common.Marshal(weights)
		config.Weights = string(data)
		return config, nil
	}
	return config, err
}

func ActivityPool(config ActivityConfig) ([]ActivityPrize, error) {
	prizes := ActivityPrizes()
	var weights []int
	if common.UnmarshalJsonStr(config.Weights, &weights) != nil || len(weights) != len(prizes) {
		return nil, common.NewMessage("Invalid reward probabilities")
	}
	sum := 0
	for i, weight := range weights {
		if weight < 0 || weight > 10000 {
			return nil, common.NewMessage("Invalid reward probabilities")
		}
		sum += weight
		prizes[i].Weight = weight
	}
	if sum != 10000 {
		return nil, common.NewMessage("Invalid reward probabilities")
	}
	return prizes, nil
}

func SaveActivityConfig(config ActivityConfig) (ActivityConfig, error) {
	if _, err := ActivityPool(config); err != nil {
		return config, err
	}
	if len(config.Contact) > 2000 {
		return config, common.NewMessage("Invalid parameters")
	}
	for _, budget := range []int64{config.BudgetBalance, config.BudgetPoints, config.BudgetCoins} {
		if budget < 0 || budget > common.MaxWalletQuota {
			return config, common.NewMessage("Invalid parameters")
		}
	}
	initial, err := GetActivityConfig()
	if err != nil {
		return config, err
	}
	if config.Enabled && initial.EnabledAt == 0 {
		if err = BackfillActivityPayments(); err != nil {
			return config, err
		}
	}
	err = DB.Transaction(func(tx *gorm.DB) error {
		if err = tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&initial).Error; err != nil {
			return err
		}
		var old ActivityConfig
		if err = lockForUpdate(tx).First(&old, 1).Error; err != nil {
			return err
		}
		if config.Version != old.Version {
			return common.NewMessage("Activity settings changed; reload before saving")
		}
		config.ID, config.EnabledAt, config.QuotaPerBalance = 1, old.EnabledAt, old.QuotaPerBalance
		if config.Enabled && !common.LogConsumeEnabled {
			return common.NewMessage("Enable consumption logs before enabling rewards")
		}
		if config.Enabled && config.EnabledAt == 0 {
			rate := operation_setting.GetUsdToCurrencyRate(operation_setting.USDExchangeRate)
			if math.IsNaN(rate) || math.IsInf(rate, 0) || rate <= 0 || math.IsNaN(common.QuotaPerUnit) || math.IsInf(common.QuotaPerUnit, 0) || common.QuotaPerUnit <= 0 {
				return common.NewMessage("Invalid activity balance conversion")
			}
			quota, err := common.WalletQuotaFromDecimalStrict(decimal.NewFromFloat(common.QuotaPerUnit).Div(decimal.NewFromFloat(rate)).Round(0))
			if err != nil || quota < 10 {
				return common.NewMessage("Invalid activity balance conversion")
			}
			config.QuotaPerBalance = int64(quota)
			config.EnabledAt = time.Now().Unix()
		}
		config.Version = old.Version + 1
		return tx.Save(&config).Error
	})
	if err == nil {
		activityStarted.Store(config.EnabledAt > 0)
	}
	return config, err
}

func activityAccount(tx *gorm.DB, userID int) (*ActivityAccount, error) {
	// Lock order is user -> account for draws and online top-ups alike.
	var user User
	if err := lockForUpdate(tx.Unscoped()).Select("id", "group", "deleted_at").First(&user, userID).Error; err != nil {
		return nil, err
	}
	account := ActivityAccount{UserID: userID}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&account).Error; err != nil {
		return nil, err
	}
	if err := lockForUpdate(tx).First(&account, userID).Error; err != nil {
		return nil, err
	}
	account.participantGroup = user.Group == ActivityParticipantGroup && !user.DeletedAt.Valid
	return &account, nil
}

func activityChange(tx *gorm.DB, account *ActivityAccount, asset string, delta int64, source, reference string) error {
	balance := &account.Points
	if asset == "coins" {
		balance = &account.Coins
	}
	if delta > common.MaxWalletQuota || delta < -common.MaxWalletQuota || *balance > int64(common.MaxWalletQuota)-max(delta, 0) || *balance < -int64(common.MaxWalletQuota)-min(delta, 0) {
		return common.NewMessage("Reward balance limit exceeded")
	}
	*balance += delta
	entry := ActivityEntry{UserID: account.UserID, Asset: asset, Delta: delta, Balance: *balance, Source: source, Reference: reference, CreatedAt: time.Now().Unix()}
	if err := tx.Create(&entry).Error; err != nil {
		return err
	}
	return tx.Save(account).Error
}

func activityRandom(maximum int64) (int64, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(maximum))
	if err != nil {
		return 0, err
	}
	return n.Int64(), nil
}

func ActivityCheckin(userID int, now time.Time) (*ActivityAccount, error) {
	config, err := GetActivityConfig()
	if err != nil {
		return nil, err
	}
	if !config.Enabled || config.CheckinPaused {
		return nil, common.NewMessage("Activity is paused")
	}
	var account *ActivityAccount
	err = DB.Transaction(func(tx *gorm.DB) error {
		account, err = activityAccount(tx, userID)
		if err != nil {
			return err
		}
		if !account.participantGroup {
			return common.NewMessage(ActivityGroupMessage)
		}
		date := now.In(activityZone).Format("2006-01-02")
		var legacy int64
		if err = tx.Model(&Checkin{}).Where("user_id = ? AND checkin_date = ?", userID, date).Count(&legacy).Error; err != nil {
			return err
		}
		if account.LastCheckin == date || legacy > 0 {
			return common.NewMessage("Already checked in today")
		}
		if account.LastCheckin != now.In(activityZone).AddDate(0, 0, -1).Format("2006-01-02") {
			account.Streak = 0
		}
		account.Streak = account.Streak%ActivityCheckinCycle + 1
		minimum, maximum := int64(ActivityCheckinMin), int64(ActivityCheckinMax)
		if account.Streak == ActivityCheckinCycle {
			minimum, maximum = ActivityCheckinBonusMin, ActivityCheckinBonusMax
		}
		bonus, err := activityRandom(maximum - minimum + 1)
		if err != nil {
			return err
		}
		account.LastCheckin = date
		account.CheckinReward = minimum + bonus
		// The legacy unique date also prevents an old client claiming quota today.
		if err = tx.Create(&Checkin{UserId: userID, CheckinDate: date, CreatedAt: now.Unix()}).Error; err != nil {
			return err
		}
		return activityChange(tx, account, "points", minimum+bonus, "checkin", date)
	})
	return account, err
}

func activityEligibility(tx *gorm.DB, account *ActivityAccount, now time.Time) (bool, error) {
	if !account.participantGroup {
		return false, common.NewMessage(ActivityGroupMessage)
	}
	date := now.In(activityZone).Format("2006-01-02")
	if account.EligibilityDate == date {
		return account.Eligible, nil
	}
	start, end := now.Add(-7*24*time.Hour).Unix(), now.Unix()
	var paid, credits int64
	if err := tx.Model(&ActivityPayment{}).Select("COALESCE(SUM(paid_cents - refunded_cents), 0)").Where("user_id = ? AND completed_at BETWEEN ? AND ?", account.UserID, start, end).Scan(&paid).Error; err != nil {
		return false, err
	}
	if err := tx.Model(&ActivityWalletCredit{}).Select("COALESCE(SUM(cents), 0)").Where("user_id = ? AND completed_at BETWEEN ? AND ?", account.UserID, start, end).Scan(&credits).Error; err != nil {
		return false, err
	}
	cents := min(paid, int64(common.MaxWalletQuota)) + min(credits, int64(common.MaxWalletQuota))
	cents = min(cents, int64(common.MaxWalletQuota))
	account.EligibilityDate, account.Eligible = date, cents >= ActivityEligibilityCents
	account.EligibilityCents = &cents
	return account.Eligible, tx.Save(account).Error
}

// Persist failed eligibility independently of the purchase transaction so spam
// never repeats the seven-day SUM after a business rejection.
func CheckActivityEligibility(userID int) error {
	now := time.Now().In(activityZone)
	cacheKey := fmt.Sprintf("activity:eligible:%d:%s", userID, now.Format("2006-01-02"))
	if common.RedisEnabled {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		value, err := common.RDB.Get(ctx, cacheKey).Result()
		cancel()
		if err == nil && value == "1" {
			return nil
		}
	}
	var eligible bool
	err := DB.Transaction(func(tx *gorm.DB) error {
		account, err := activityAccount(tx, userID)
		if err != nil {
			return err
		}
		eligible, err = activityEligibility(tx, account, time.Now())
		return err
	})
	if err != nil {
		return err
	}
	if !eligible {
		return common.NewMessage(ActivityEligibilityMessage)
	}
	if common.RedisEnabled {
		midnight := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, activityZone)
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		_ = common.RDB.Set(ctx, cacheKey, "1", time.Until(midnight)).Err()
		cancel()
	}
	return nil
}

// activityDrawKeys derives one stored key per draw. A single draw keeps the
// client key; a ten-draw stores key#0..key#9 under the same unique index, so a
// retry of the whole batch finds all ten committed rows.
func activityDrawKeys(key string, count int) ([]string, error) {
	if (count != 1 && count != ActivityBatchSize) || len(key) < 16 || len(key) > 60 || strings.Contains(key, "#") {
		return nil, common.NewMessage("Invalid request key")
	}
	if count == 1 {
		return []string{key}, nil
	}
	keys := make([]string, count)
	for i := range count {
		keys[i] = fmt.Sprintf("%s#%d", key, i)
	}
	return keys, nil
}

// ActivityDraws performs one draw or a ten-draw in a single transaction: all
// draws are charged and awarded together, or none are.
func ActivityDraws(userID int, key string, count int) ([]ActivityDraw, error) {
	keys, err := activityDrawKeys(key, count)
	if err != nil {
		return nil, err
	}
	// Retries return the committed result even after pause, midnight or expiration.
	allKeys, _ := activityDrawKeys(key, ActivityBatchSize)
	allKeys = append(allKeys, key)
	results := []ActivityDraw{}
	if err = DB.Where("user_id = ? AND request_key IN ?", userID, allKeys).Order("id").Find(&results).Error; err != nil {
		return nil, err
	}
	if len(results) == count {
		return results, nil
	}
	if len(results) > 0 {
		return nil, common.NewMessage("Invalid request key")
	}
	config, err := GetActivityConfig()
	if err != nil {
		return nil, err
	}
	if !config.Enabled || !config.DrawEnabled {
		return nil, common.NewMessage("Activity is paused")
	}
	pool, err := ActivityPool(config)
	if err != nil {
		return nil, err
	}
	if err = CheckActivityEligibility(userID); err != nil {
		return nil, err
	}
	var cache quotaCreditCache
	credit := 0
	showcase := false
	err = DB.Transaction(func(tx *gorm.DB) error {
		account, err := activityAccount(tx, userID)
		if err != nil {
			return err
		}
		results = results[:0]
		if err = tx.Where("user_id = ? AND request_key IN ?", userID, allKeys).Order("id").Find(&results).Error; err != nil {
			return err
		}
		if len(results) > 0 {
			if len(results) != count {
				return common.NewMessage("Invalid request key")
			}
			return nil
		}
		now := time.Now()
		eligible, err := activityEligibility(tx, account, now)
		if err != nil {
			return err
		}
		if !eligible {
			return common.NewMessage(ActivityEligibilityMessage)
		}
		date := now.In(activityZone).Format("2006-01-02")
		if account.DrawDate != date {
			account.DrawDate, account.DrawCount = date, 0
		}
		if account.DrawCount+count > ActivityDrawLimit {
			return common.NewMessage("Daily draw limit reached")
		}
		if account.Points < int64(ActivityDrawCost*count) {
			return common.NewMessage("Insufficient points")
		}
		if err = activityChange(tx, account, "points", -int64(ActivityDrawCost*count), "draw_cost", key); err != nil {
			return err
		}
		for _, drawKey := range keys {
			roll, err := activityRandom(10000)
			if err != nil {
				return err
			}
			prize := pool[len(pool)-1]
			for _, candidate := range pool {
				if roll < int64(candidate.Weight) {
					prize = candidate
					break
				}
				roll -= int64(candidate.Weight)
			}
			// Pity advances draw by draw, so it can trigger inside a ten-draw.
			guaranteed := account.Pity >= ActivityPityAfter-1
			if guaranteed && prize.Key != "balance10" {
				for _, candidate := range pool {
					if candidate.Key == "balance1" {
						prize = candidate
						break
					}
				}
			}
			bonus, err := activityRandom(prize.Max - prize.Min + 1)
			if err != nil {
				return err
			}
			amount := prize.Min + bonus
			account.DrawCount++
			account.Pity++
			if prize.Key == "balance1" || prize.Key == "balance10" {
				account.Pity = 0
			}
			result := ActivityDraw{UserID: userID, RequestKey: drawKey, Prize: prize.Key, Amount: amount, Guaranteed: guaranteed, PoolVersion: config.Version, PoolWeights: config.Weights, CreatedAt: now.Unix()}
			if prize.Asset == "balance" {
				quota, err := common.WalletQuotaFromDecimalStrict(decimal.NewFromInt(config.QuotaPerBalance).Mul(decimal.NewFromInt(amount)).Div(decimal.NewFromInt(10)).Floor())
				if err != nil || quota <= 0 || quota > common.MaxWalletQuota-credit {
					return common.NewMessage("Invalid activity balance conversion")
				}
				credit += quota
				result.Quota = quota
			} else if amount > 0 {
				if err = activityChange(tx, account, prize.Asset, amount, "draw_prize", drawKey); err != nil {
					return err
				}
			}
			if err = tx.Create(&result).Error; err != nil {
				return err
			}
			showcase = showcase || slices.Contains(ActivityShowcasePrizes, prize.Key)
			results = append(results, result)
		}
		// Persist the final draw count and pity; the last prize may not have
		// written the account through activityChange.
		if err = tx.Save(account).Error; err != nil {
			return err
		}
		if credit > 0 {
			return creditTopUpQuota(tx, userID, credit, nil, &cache)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if credit > 0 {
		syncCreditUserQuotaCache(userID, credit, "activity reward", cache)
	}
	if showcase {
		activityWinnersCache.Store(nil)
	}
	return results, nil
}

func activityCode() (string, error) {
	var bytes [24]byte
	if _, err := rand.Read(bytes[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(bytes[:]), nil
}

func activityCodeHash(code string) string {
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])
}
