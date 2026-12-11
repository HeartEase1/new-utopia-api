package model

import (
	"fmt"
	"github.com/glebarez/sqlite"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func activityFixture(t *testing.T) (User, ActivityConfig) {
	t.Helper()
	activitySummaryCache = ActivityDailySummary{}
	activityHoldingsCache.updatedAt = time.Time{}
	tables := []any{&ActivityConfig{}, &ActivityAccount{}, &ActivityEntry{}, &ActivityDraw{}, &ActivityPayment{}, &ActivityWalletCredit{}, &ActivityProduct{}, &ActivityOrder{}, &ActivityDailyUsage{}, &ActivityDailyRun{}, &Checkin{}, &Midjourney{}}
	require.NoError(t, DB.AutoMigrate(tables...))
	require.NoError(t, DB.AutoMigrate(tables...))
	truncateTables(t)
	t.Cleanup(func() {
		for _, table := range tables {
			require.NoError(t, DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Delete(table).Error)
		}
		activitySchemaReady.Store(false)
		activityStarted.Store(false)
	})
	activitySchemaReady.Store(true)
	activityStarted.Store(true)
	config, err := GetActivityConfig()
	require.NoError(t, err)
	config.Enabled, config.EnabledAt, config.QuotaPerBalance = true, time.Now().AddDate(0, 0, -10).Unix(), 1000
	require.NoError(t, DB.Create(&config).Error)
	user := User{Username: "activity-test", Status: common.UserStatusEnabled, Role: common.RoleCommonUser, Quota: 100000, Group: "default", AuthVersion: 1}
	require.NoError(t, DB.Create(&user).Error)
	require.NoError(t, DB.Create(&ActivityAccount{UserID: user.Id, Points: 2000, Coins: 100}).Error)
	require.NoError(t, DB.Create(&ActivityPayment{TopUpID: 100000, UserID: user.Id, PaidCents: 1000, CompletedAt: time.Now().Unix()}).Error)
	return user, config
}

func TestActivityPauseEligibilityAndLinkedRecords(t *testing.T) {
	user, config := activityFixture(t)
	config.CheckinPaused = true
	config.BudgetPoints = 500
	config.Weights = "[0,10000,0,0,0,0,0,0,0,0]"
	_, err := SaveActivityConfig(config)
	require.NoError(t, err)
	_, err = ActivityCheckin(user.Id, time.Now())
	require.Error(t, err)
	draws, err := ActivityDraws(user.Id, "reporting-ten-draw-001", ActivityBatchSize)
	require.NoError(t, err)
	detail, err := GetActivityDetail(user.Id, false, "draws", draws[0].ID)
	require.NoError(t, err)
	assert.Len(t, detail.Draws, 10)
	require.Len(t, detail.Entries, 11)
	assert.EqualValues(t, -1000, detail.Entries[0].Delta)
	assert.EqualValues(t, 1500, detail.Entries[10].Balance)
	recovered, err := GetActivityResult(user.Id, "draw", "reporting-ten-draw-001")
	require.NoError(t, err)
	assert.Equal(t, draws, recovered)
	recovered, err = GetActivityResult(user.Id+1, "draw", "reporting-ten-draw-001")
	require.NoError(t, err)
	assert.Nil(t, recovered)
	_, err = GetActivityDetail(user.Id+1, false, "draws", draws[0].ID)
	require.ErrorIs(t, err, gorm.ErrRecordNotFound)
	_, err = GetActivityDetail(user.Id+1, true, "entries", detail.Entries[0].ID)
	require.NoError(t, err)
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	require.NotNil(t, account.EligibilityCents)
	assert.EqualValues(t, 1000, *account.EligibilityCents)
	require.NoError(t, DB.Model(&ActivityPayment{}).Where("user_id = ?", user.Id).Update("refunded_cents", 1000).Error)
	require.NoError(t, CheckActivityEligibility(user.Id))
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 1000, *account.EligibilityCents, "qualification shows its saved snapshot, not a new aggregation")
	require.NoError(t, DB.Model(&account).Update("draw_date", "2000-01-01").Error)
	_, err = ActivityDraws(user.Id, "reporting-ten-draw-001", 1)
	require.Error(t, err, "changing a retry's batch size must not charge again")
}

func TestActivityReportingRefundPrivacyAndDailyTotals(t *testing.T) {
	user, _ := activityFixture(t)
	product, err := SaveActivityProduct(ActivityProduct{Name: "reporting", Price: 20, Stock: 2, LimitPerUser: 2, ValidDays: 7, Active: true})
	require.NoError(t, err)
	order, err := RedeemActivityProduct(user.Id, product.ID, 20, "reporting-order-001")
	require.NoError(t, err)
	require.NoError(t, CloseActivityOrder(order.ID, user.Id, "cancelled"))
	detail, err := GetActivityDetail(user.Id, false, "orders", order.ID)
	require.NoError(t, err)
	require.Len(t, detail.Orders, 1)
	assert.NotEmpty(t, detail.Orders[0].Code)
	require.Len(t, detail.Entries, 2)
	assert.EqualValues(t, 20, detail.Entries[1].Delta)
	detail, err = GetActivityDetail(user.Id+1, true, "orders", order.ID)
	require.NoError(t, err)
	assert.Empty(t, detail.Orders[0].Code)
	_, err = GetActivityDetail(user.Id+1, false, "orders", order.ID)
	require.ErrorIs(t, err, gorm.ErrRecordNotFound)
	now := time.Now().Unix()
	require.NoError(t, DB.Create(&[]ActivityEntry{
		{UserID: user.Id, Asset: "points", Delta: 200, Source: "checkin", CreatedAt: now},
		{UserID: user.Id, Asset: "points", Delta: -100, Source: "draw_cost", CreatedAt: now},
		{UserID: user.Id, Asset: "coins", Delta: 91, Source: "consumption", CreatedAt: now},
		{UserID: user.Id, Asset: "coins", Delta: 8, Source: "consumption", CreatedAt: now - 86400},
	}).Error)
	require.NoError(t, DB.Create(&[]ActivityDraw{
		{UserID: user.Id, RequestKey: "summary-regular", Quota: 100, CreatedAt: now},
		{UserID: user.Id, RequestKey: "summary-pity", Quota: 1000, Guaranteed: true, CreatedAt: now},
	}).Error)
	summary, err := GetActivityDailySummary()
	require.NoError(t, err)
	assert.EqualValues(t, 200, summary.Points)
	assert.EqualValues(t, 91, summary.Coins, "refunds are not newly issued rewards")
	assert.Zero(t, summary.PendingOrders)
	assert.ElementsMatch(t, []ActivityDrawTotal{{Count: 1, Quota: 100}, {Guaranteed: true, Count: 1, Quota: 1000}}, summary.Draws)
	assert.Equal(t, ActivityHoldings{Points: 2000, Coins: 100}, summary.Holdings)
}

func TestActivityWalletCreditsCountOnceTowardsEligibility(t *testing.T) {
	user, _ := activityFixture(t)
	require.NoError(t, DB.AutoMigrate(&Redemption{}))
	const key = "activity-eligibility-credit-code"
	oldRate, oldUnit := operation_setting.USDExchangeRate, common.QuotaPerUnit
	t.Cleanup(func() { operation_setting.USDExchangeRate, common.QuotaPerUnit = oldRate, oldUnit })
	operation_setting.USDExchangeRate, common.QuotaPerUnit = 5, 500000
	require.NoError(t, DB.Model(&ActivityPayment{}).Where("user_id = ?", user.Id).Updates(map[string]any{"paid_cents": 500, "refunded_cents": 200}).Error)
	require.NoError(t, DB.Create(&ActivityWalletCredit{UserID: user.Id, Cents: 1000, Source: "admin", CompletedAt: time.Now().Add(-8 * 24 * time.Hour).Unix()}).Error)
	require.ErrorContains(t, CheckActivityEligibility(user.Id), ActivityEligibilityMessage)
	code := Redemption{Key: key, Quota: 300000, Status: common.RedemptionCodeStatusEnabled}
	require.NoError(t, code.Insert())
	t.Cleanup(func() { assert.NoError(t, DB.Unscoped().Delete(&code).Error) })
	quota, err := Redeem(key, user.Id)
	require.NoError(t, err)
	assert.Equal(t, 300000, quota)
	_, err = Redeem(key, user.Id)
	require.ErrorIs(t, err, ErrRedeemFailed)
	require.ErrorContains(t, CheckActivityEligibility(user.Id), ActivityEligibilityMessage)
	_, err = AdjustUserQuota(user.Id, common.RoleRootUser, "subtract", 10000)
	require.NoError(t, err)
	_, err = AdjustUserQuota(user.Id, common.RoleRootUser, "add", 100000)
	require.NoError(t, err)
	_, err = AdjustUserQuota(user.Id, common.RoleRootUser, "override", 790000)
	require.NoError(t, err)
	operation_setting.USDExchangeRate = 10
	require.NoError(t, CheckActivityEligibility(user.Id))
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	require.NotNil(t, account.EligibilityCents)
	assert.EqualValues(t, 1000, *account.EligibilityCents)
	assert.EqualValues(t, 2000, account.Points)
	var rewardCount int64
	require.NoError(t, DB.Model(&ActivityEntry{}).Where("user_id = ?", user.Id).Count(&rewardCount).Error)
	assert.Zero(t, rewardCount)
}

func TestActivityHoldingsReadCurrentUsersAndExcludePointDebtFromTotal(t *testing.T) {
	user, _ := activityFixture(t)
	other := User{Username: "other-holder", AffCode: "hold1"}
	unused := User{Username: "unused-holder", AffCode: "hold2"}
	deleted := User{Username: "deleted-holder", AffCode: "hold3"}
	for _, row := range []*User{&other, &unused, &deleted} {
		require.NoError(t, DB.Create(row).Error)
	}
	require.NoError(t, DB.Create(&[]ActivityAccount{{UserID: other.Id, Points: -20, Coins: 45}, {UserID: deleted.Id, Points: 300, Coins: 400}}).Error)
	require.NoError(t, DB.Delete(&deleted).Error)
	summary, err := GetActivityDailySummary()
	require.NoError(t, err)
	assert.Equal(t, ActivityHoldings{Points: 2000, Coins: 145}, summary.Holdings)
	for _, tc := range []struct {
		user User
		want ActivityHoldings
	}{{user, ActivityHoldings{Points: 2000, Coins: 100}}, {other, ActivityHoldings{Points: -20, Coins: 45}}, {unused, ActivityHoldings{}}} {
		got, err := GetActivityUserHoldings(tc.user.Id)
		require.NoError(t, err)
		assert.Equal(t, ActivityUserHoldings{UserID: tc.user.Id, Username: tc.user.Username, ActivityHoldings: tc.want}, got)
	}
	_, err = GetActivityUserHoldings(deleted.Id)
	require.ErrorIs(t, err, gorm.ErrRecordNotFound)
}

func TestActivityHoldingsStayCachedAcrossDailySummaryRefreshes(t *testing.T) {
	user, _ := activityFixture(t)
	initial, err := GetActivityDailySummary()
	require.NoError(t, err)
	require.NoError(t, DB.Model(&ActivityAccount{}).Where("user_id = ?", user.Id).Update("points", 2100).Error)
	require.NoError(t, DB.Create(&ActivityEntry{UserID: user.Id, Asset: "points", Delta: 100, Source: "checkin", CreatedAt: time.Now().Unix()}).Error)

	activitySummaryCache.UpdatedAt -= 60
	activityHoldingsCache.updatedAt = time.Now().Add(-30 * time.Minute)
	refreshed, err := GetActivityDailySummary()
	require.NoError(t, err)
	assert.EqualValues(t, 100, refreshed.Points)
	assert.Equal(t, initial.Holdings, refreshed.Holdings)
	account, err := GetActivityUserHoldings(user.Id)
	require.NoError(t, err)
	assert.EqualValues(t, 2100, account.Points)

	activitySummaryCache.UpdatedAt -= 60
	activityHoldingsCache.updatedAt = time.Now().Add(-time.Hour)
	refreshed, err = GetActivityDailySummary()
	require.NoError(t, err)
	assert.EqualValues(t, 2100, refreshed.Holdings.Points)
}

func TestActivityDefaultRewardMix(t *testing.T) {
	weights := make([]int, 0, 10)
	for _, prize := range ActivityPrizes() {
		weights = append(weights, prize.Weight)
	}
	encoded, err := common.Marshal(weights)
	require.NoError(t, err)
	pool, err := ActivityPool(ActivityConfig{Weights: string(encoded)})
	require.NoError(t, err)
	actual := make(map[string]int, len(pool))
	for _, prize := range pool {
		actual[prize.Key] = prize.Weight
	}
	assert.Equal(t, map[string]int{
		"none": 1450, "points50": 3700, "points100": 1800, "points200": 200,
		"coins_small": 2400, "coins_medium": 130, "coins_large": 19,
		"balance01": 200, "balance1": 100, "balance10": 1,
	}, actual, "ordinary draws favor small rewards while keeping balance and large rewards rare")
	custom, err := ActivityPool(ActivityConfig{Weights: "[10000,0,0,0,0,0,0,0,0,0]"})
	require.NoError(t, err)
	assert.Equal(t, 10000, custom[0].Weight, "existing administrator probabilities take precedence over defaults")
	assert.Zero(t, custom[8].Weight)
}

func TestActivityCheckinCycleAndLegacyClaim(t *testing.T) {
	user, _ := activityFixture(t)
	now := time.Now().In(activityZone).AddDate(0, 0, -8)
	var total int64
	for day := range 7 {
		before := int64(2000) + total
		account, err := ActivityCheckin(user.Id, now.AddDate(0, 0, day))
		require.NoError(t, err)
		delta := account.Points - before
		low, high := int64(40), int64(100)
		if day == 6 {
			low, high = 160, 400
		}
		assert.GreaterOrEqual(t, delta, low)
		assert.LessOrEqual(t, delta, high)
		total += delta
		_, err = ActivityCheckin(user.Id, now.AddDate(0, 0, day))
		require.Error(t, err)
	}
	assert.GreaterOrEqual(t, total, int64(400))
	assert.LessOrEqual(t, total, int64(1000))
	account, err := ActivityCheckin(user.Id, now.AddDate(0, 0, 7))
	require.NoError(t, err)
	assert.Equal(t, 1, account.Streak)
	account, err = ActivityCheckin(user.Id, now.AddDate(0, 0, 9))
	require.NoError(t, err)
	assert.Equal(t, 1, account.Streak)
	legacyDate := now.AddDate(0, 0, 10)
	require.NoError(t, DB.Create(&Checkin{UserId: user.Id, CheckinDate: legacyDate.Format("2006-01-02")}).Error)
	_, err = ActivityCheckin(user.Id, legacyDate)
	require.Error(t, err)
}

func TestActivityDefaultGroupParticipation(t *testing.T) {
	user, config := activityFixture(t)
	product, err := SaveActivityProduct(ActivityProduct{Name: "gift", Price: 20, Stock: 2, LimitPerUser: 2, ValidDays: 7, Active: true})
	require.NoError(t, err)
	order, err := RedeemActivityProduct(user.Id, product.ID, 20, "before-group-change")
	require.NoError(t, err)
	require.NoError(t, DB.Model(&user).Update("group", "discount").Error)
	_, err = ActivityCheckin(user.Id, time.Now())
	require.ErrorContains(t, err, ActivityGroupMessage)
	_, err = ActivityDraws(user.Id, "after-group-change", 1)
	require.ErrorContains(t, err, ActivityGroupMessage)
	_, err = RedeemActivityProduct(user.Id, product.ID, 20, "after-group-change")
	require.ErrorContains(t, err, ActivityGroupMessage)
	require.NoError(t, CloseActivityOrder(order.ID, user.Id, "cancelled"))

	payment := TopUp{Id: 210, UserId: user.Id, PaidCNYCents: 1000}
	require.NoError(t, DB.Transaction(func(tx *gorm.DB) error { return creditActivityPayment(tx, &payment) }))
	require.NoError(t, RecordActivityPaymentRefund(payment.Id, 1000, 1))
	start := time.Now().In(activityZone).AddDate(0, 0, -2)
	task := Task{TaskID: "group-usage", UserId: user.Id, Status: TaskStatusSuccess, FinishTime: start.Unix(), Quota: 3000}
	require.NoError(t, DB.Create(&task).Error)
	require.NoError(t, SettleActivityDay(config, start))
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 2000, account.Points)
	assert.EqualValues(t, 100, account.Coins)
	assert.Zero(t, account.DrawCount)
	require.NoError(t, DB.Model(&user).Update("group", ActivityParticipantGroup).Error)
	task.Quota = 4000
	require.NoError(t, task.UpdateQuota())
	require.NoError(t, SettleActivityDay(config, start))
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 101, account.Coins, "only the newly settled unit earns a coin")
	_, err = ActivityCheckin(user.Id, time.Now())
	require.NoError(t, err)
}

func TestActivityRechargeFractionRefundAndDailyQualification(t *testing.T) {
	user, _ := activityFixture(t)
	require.NoError(t, DB.Where("user_id = ?", user.Id).Delete(&ActivityPayment{}).Error)
	require.Error(t, CheckActivityEligibility(user.Id))
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.False(t, account.Eligible)
	assert.NotEmpty(t, account.EligibilityDate)
	for i := range 2 {
		order := TopUp{Id: 200 + i, UserId: user.Id, PaidCurrency: "CNY", PaidCNYCents: 15, CompleteTime: time.Now().Unix()}
		require.NoError(t, DB.Transaction(func(tx *gorm.DB) error { return creditActivityPayment(tx, &order) }))
		require.NoError(t, DB.Transaction(func(tx *gorm.DB) error { return creditActivityPayment(tx, &order) }))
	}
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 2003, account.Points)
	assert.Zero(t, account.PointRemainder)
	order := TopUp{Id: 202, UserId: user.Id, PaidCurrency: "CNY", PaidCNYCents: 1000, CompleteTime: time.Now().Unix()}
	require.NoError(t, DB.Transaction(func(tx *gorm.DB) error { return creditActivityPayment(tx, &order) }))
	require.NoError(t, CheckActivityEligibility(user.Id))
	require.NoError(t, RecordActivityPaymentRefund(202, 1000, 1))
	require.NoError(t, RecordActivityPaymentRefund(202, 1000, 1))
	require.NoError(t, CheckActivityEligibility(user.Id), "qualified users keep today's access after refund")
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 2003, account.Points)
	require.NoError(t, DB.Model(&account).Update("eligibility_date", "2000-01-01").Error)
	require.Error(t, CheckActivityEligibility(user.Id))
	require.NoError(t, RecordActivityPaymentRefund(200, 15, 1))
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 2001, account.Points)
	assert.EqualValues(t, 5, account.PointRemainder)
}

func TestActivityVerifiedPaymentDiscountAndCurrency(t *testing.T) {
	previousRate := operation_setting.USDExchangeRate
	operation_setting.USDExchangeRate = 7
	t.Cleanup(func() { operation_setting.USDExchangeRate = previousRate })
	for _, tc := range []struct {
		currency, rate string
		paid, want     int64
	}{
		// CNY counts directly and USD uses the site exchange rate. A checkout
		// snapshot taken before the activity stopped keeping its own rate table
		// still values that order.
		{"CNY", "1", 75, 75}, {"USD", "7", 75, 525}, {"USD", "", 75, 525},
		// Currencies the site has no rate for are not valued by guesswork.
		{"JPY", "", 1000, 0}, {"EUR", "", 100, 0},
		{"JPY", "0.05", 1000, 5000}, {"EUR", "8", 100, 800}, {"USD", "7", -1, 0},
	} {
		order := TopUp{Money: 100, PaidCurrency: tc.currency, PaidExchangeRate: tc.rate, PaidCNYCents: 70000}
		order.ApplyVerifiedActivityPayment([]VerifiedActivityPayment{{Minor: tc.paid, Currency: tc.currency}})
		assert.Equal(t, tc.want, order.PaidCNYCents)
		if tc.currency == "JPY" {
			assert.Equal(t, "1000", order.PaidAmount)
		}
	}
}

func TestActivityDrawIdempotencyGuaranteeAndCacheReservation(t *testing.T) {
	user, config := activityFixture(t)
	useUserCacheMiniRedis(t)
	require.NoError(t, populateUserCache(user))
	require.NoError(t, common.RDB.HSet(t.Context(), getUserCacheKey(user.Id), "Quota", 20000).Err())
	config.Weights = `[10000,0,0,0,0,0,0,0,0,0]`
	require.NoError(t, DB.Save(&config).Error)
	require.NoError(t, DB.Model(&ActivityAccount{}).Where("user_id = ?", user.Id).Update("pity", 49).Error)
	draws, err := ActivityDraws(user.Id, "guaranteed-request-1", 1)
	require.NoError(t, err)
	require.Len(t, draws, 1)
	assert.Equal(t, "balance1", draws[0].Prize)
	assert.True(t, draws[0].Guaranteed)
	assert.Equal(t, 1000, draws[0].Quota)
	replay, err := ActivityDraws(user.Id, "guaranteed-request-1", 1)
	require.NoError(t, err)
	assert.Equal(t, draws[0].ID, replay[0].ID)
	cached, err := common.RDB.HGet(t.Context(), getUserCacheKey(user.Id), "Quota").Int64()
	require.NoError(t, err)
	assert.EqualValues(t, 21000, cached, "retain the 80000 reserved by running requests")
	var current User
	require.NoError(t, DB.First(&current, user.Id).Error)
	assert.Equal(t, 101000, current.Quota)
	config.DrawEnabled = false
	require.NoError(t, DB.Save(&config).Error)
	replay, err = ActivityDraws(user.Id, "guaranteed-request-1", 1)
	require.NoError(t, err)
	assert.Equal(t, draws[0].ID, replay[0].ID)
}

func TestActivityTenDrawIsAtomicAndAdvancesPityPerDraw(t *testing.T) {
	user, config := activityFixture(t)
	useUserCacheMiniRedis(t)
	require.NoError(t, populateUserCache(user))
	require.NoError(t, common.RDB.HSet(t.Context(), getUserCacheKey(user.Id), "Quota", 20000).Err())
	config.Weights = `[10000,0,0,0,0,0,0,0,0,0]`
	require.NoError(t, DB.Save(&config).Error)
	today := time.Now().In(activityZone).Format("2006-01-02")

	// One draw already used today leaves nine: the whole ten-draw is refused.
	require.NoError(t, DB.Model(&ActivityAccount{}).Where("user_id = ?", user.Id).Updates(map[string]any{"draw_count": 1, "draw_date": today, "pity": 45}).Error)
	_, err := ActivityDraws(user.Id, "ten-draw-request-1", 10)
	require.Error(t, err)
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 2000, account.Points)
	assert.Equal(t, 1, account.DrawCount)
	var draws int64
	require.NoError(t, DB.Model(&ActivityDraw{}).Count(&draws).Error)
	assert.Zero(t, draws)

	require.NoError(t, DB.Model(&ActivityAccount{}).Where("user_id = ?", user.Id).Update("draw_count", 0).Error)
	results, err := ActivityDraws(user.Id, "ten-draw-request-1", 10)
	require.NoError(t, err)
	require.Len(t, results, 10)
	// Pity 45 reaches the guarantee on the fifth draw, then counts again.
	for i, draw := range results {
		if i == 4 {
			assert.Equal(t, "balance1", draw.Prize)
			assert.True(t, draw.Guaranteed)
			continue
		}
		assert.Equal(t, "none", draw.Prize)
	}
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 1000, account.Points)
	assert.Equal(t, 10, account.DrawCount)
	assert.Equal(t, 5, account.Pity)
	require.NoError(t, DB.First(&user, user.Id).Error)
	assert.Equal(t, 101000, user.Quota)
	cached, err := common.RDB.HGet(t.Context(), getUserCacheKey(user.Id), "Quota").Int64()
	require.NoError(t, err)
	assert.EqualValues(t, 21000, cached)
	var cost []ActivityEntry
	require.NoError(t, DB.Where("source = ?", "draw_cost").Find(&cost).Error)
	require.Len(t, cost, 1)
	assert.EqualValues(t, -1000, cost[0].Delta)

	replay, err := ActivityDraws(user.Id, "ten-draw-request-1", 10)
	require.NoError(t, err)
	require.Len(t, replay, 10)
	assert.Equal(t, results[0].ID, replay[0].ID)
	assert.Equal(t, results[9].ID, replay[9].ID)
	_, err = ActivityDraws(user.Id, "eleventh-draw-fails", 1)
	require.Error(t, err)
	_, err = ActivityDraws(user.Id, "ten-draw-request-1#0", 1)
	require.Error(t, err, "client keys cannot address one draw of a ten-draw")
}

func TestActivityWinnersShowOnlyRarePrizesWithMaskedNames(t *testing.T) {
	user, _ := activityFixture(t)
	activityWinnersCache.Store(nil)
	t.Cleanup(func() { activityWinnersCache.Store(nil) })
	now := time.Now().Unix()
	old := time.Now().Add(-31 * 24 * time.Hour).Unix()
	require.NoError(t, DB.Create(&[]ActivityDraw{
		{UserID: user.Id, RequestKey: "winner-feed-0001", Prize: "points50", Amount: 50, CreatedAt: now},
		{UserID: user.Id, RequestKey: "winner-feed-0002", Prize: "balance1", Amount: 10, Quota: 1000, CreatedAt: now},
		{UserID: user.Id, RequestKey: "winner-feed-0003", Prize: "coins_large", Amount: 15, CreatedAt: now},
		{UserID: user.Id, RequestKey: "winner-feed-0004", Prize: "balance10", Amount: 100, CreatedAt: old},
	}).Error)
	feed, err := GetActivityWinners()
	require.NoError(t, err)
	require.Len(t, feed.Winners, 2)
	assert.Equal(t, "coins_large", feed.Winners[0].Prize)
	assert.Equal(t, "balance1", feed.Winners[1].Prize)
	assert.Equal(t, "a***t", feed.Winners[0].Name)
	assert.EqualValues(t, 1, feed.BalanceCount)

	for name, want := range map[string]string{"": "***", "z": "z***", "张三": "张***", "王小明": "王***明"} {
		assert.Equal(t, want, MaskActivityName(name))
	}
}

func TestActivityConcurrentFinalDrawAndLastStock(t *testing.T) {
	user, config := activityFixture(t)
	if !common.UsingMainDatabase(common.DatabaseTypeSQLite) {
		sqlDB, err := DB.DB()
		require.NoError(t, err)
		sqlDB.SetMaxOpenConns(6)
		t.Cleanup(func() { sqlDB.SetMaxOpenConns(1) })
	}
	config.Weights = `[10000,0,0,0,0,0,0,0,0,0]`
	require.NoError(t, DB.Save(&config).Error)
	require.NoError(t, DB.Model(&ActivityAccount{}).Where("user_id = ?", user.Id).Updates(map[string]any{"draw_count": 9, "draw_date": time.Now().In(activityZone).Format("2006-01-02")}).Error)
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for i := range 2 {
		wg.Go(func() { _, err := ActivityDraws(user.Id, fmt.Sprintf("concurrent-draw-%d", i), 1); results <- err })
	}
	wg.Wait()
	close(results)
	success := 0
	for err := range results {
		if err == nil {
			success++
		}
	}
	assert.Equal(t, 1, success)
	product, err := SaveActivityProduct(ActivityProduct{Name: "Test item", Price: 50, Stock: 1, LimitPerUser: 1, ValidDays: 1, Active: true})
	require.NoError(t, err)
	require.Positive(t, product.ID)
	_, err = RedeemActivityProduct(user.Id, product.ID, 49, "wrong-price-request")
	require.Error(t, err)
	second := User{Username: "activity-second", AffCode: "act2", Status: common.UserStatusEnabled, Role: common.RoleCommonUser, Group: "default"}
	require.NoError(t, DB.Create(&second).Error)
	require.NoError(t, DB.Create(&ActivityAccount{UserID: second.Id, Coins: 100}).Error)
	require.NoError(t, DB.Create(&ActivityPayment{TopUpID: 100001, UserID: second.Id, PaidCents: 1000, CompletedAt: time.Now().Unix()}).Error)
	results = make(chan error, 2)
	for i, buyer := range []int{user.Id, second.Id} {
		wg.Go(func() {
			_, err := RedeemActivityProduct(buyer, product.ID, 50, fmt.Sprintf("concurrent-redeem-%d", i))
			results <- err
		})
	}
	wg.Wait()
	close(results)
	success = 0
	for err := range results {
		if err == nil {
			success++
		}
	}
	assert.Equal(t, 1, success)
	var order ActivityOrder
	require.NoError(t, DB.Where("product_id = ?", product.ID).First(&order).Error)
	replay, err := RedeemActivityProduct(order.UserID, product.ID, 50, order.RequestKey)
	require.NoError(t, err)
	assert.Equal(t, order.ID, replay.ID)
	require.NoError(t, CloseActivityOrder(order.ID, 1, "cancelled"))
	require.NoError(t, CloseActivityOrder(order.ID, 1, "cancelled"))
	require.Error(t, CloseActivityOrder(order.ID, 1, "redeemed"))
	require.NoError(t, DB.First(&product, product.ID).Error)
	assert.Equal(t, 1, product.Stock)
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 100, account.Coins)
}

func TestActivityDailyFloorNoCarryRestartAndTaskRefund(t *testing.T) {
	user, config := activityFixture(t)
	now := time.Now().In(activityZone)
	start := time.Date(now.Year(), now.Month(), now.Day()-2, 0, 0, 0, 0, activityZone)
	for day := range 2 {
		stamp := start.AddDate(0, 0, day).Unix() + 3600
		logs := []Log{{UserId: user.Id, CreatedAt: stamp, Type: LogTypeConsume, Quota: 600}, {UserId: user.Id, CreatedAt: stamp, Type: LogTypeConsume, Quota: 600}, {UserId: user.Id, CreatedAt: stamp, Type: LogTypeConsume, Quota: 100000, Other: `{"billing_source":"subscription"}`}, {UserId: user.Id, CreatedAt: stamp, Type: LogTypeConsume, Quota: 100000, Other: `{"activity_settlement_failed":true}`}, {UserId: user.Id, CreatedAt: stamp, Type: LogTypeConsume, Quota: 100000, Other: `{"task_id":"test-task"}`}}
		require.NoError(t, DB.Create(&logs).Error)
	}
	task := Task{TaskID: "test-task", UserId: user.Id, Quota: 1000, Status: TaskStatusSuccess, FinishTime: start.Unix() + 4000}
	require.NoError(t, DB.Create(&task).Error)
	require.NoError(t, SettleActivityDay(config, start))
	require.NoError(t, SettleActivityDay(config, start))
	require.NoError(t, SettleActivityDay(config, start.AddDate(0, 0, 1)))
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 103, account.Coins)
	var ledger int64
	require.NoError(t, DB.Model(&ActivityEntry{}).Where("source = ?", "daily_usage").Count(&ledger).Error)
	assert.EqualValues(t, 2, ledger)
	// Historical synchronous logs may be removed once their base was snapshotted.
	require.NoError(t, DB.Where("created_at >= ?", start.Unix()).Delete(&Log{}).Error)
	task.Quota = 0
	require.NoError(t, task.UpdateQuota())
	require.NoError(t, SettleActivityDay(config, start))
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 102, account.Coins)
	require.NoError(t, SettleActivityDay(config, start))
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 102, account.Coins)
	var usage ActivityDailyUsage
	require.NoError(t, DB.Where("user_id = ? AND date = ?", user.Id, start.Format("2006-01-02")).First(&usage).Error)
	assert.EqualValues(t, 1200, usage.Quota)
	assert.EqualValues(t, 1, usage.Coins)
}

func TestActivityPendingDayProtectsSourceLogs(t *testing.T) {
	_, config := activityFixture(t)
	first := time.Unix(config.EnabledAt, 0).In(activityZone)
	first = time.Date(first.Year(), first.Month(), first.Day(), 0, 0, 0, 0, activityZone)
	cutoff, err := activityLogCleanupCutoff(time.Now().Unix())
	require.NoError(t, err)
	assert.Equal(t, first.Unix(), cutoff)
	require.NoError(t, SettleActivityDay(config, first))
	cutoff, err = activityLogCleanupCutoff(time.Now().Unix())
	require.NoError(t, err)
	assert.Equal(t, first.AddDate(0, 0, 1).Unix(), cutoff)
}

// ACTIVITY_UPGRADE_DSN points to a disposable database initialized by the released image.
func TestActivityReleasedSchemaUpgrade(t *testing.T) {
	dsn := os.Getenv("ACTIVITY_UPGRADE_DSN")
	if dsn == "" {
		t.Skip("set ACTIVITY_UPGRADE_DSN for released-image upgrade verification")
	}
	var dialect gorm.Dialector
	switch {
	case common.UsingMainDatabase(common.DatabaseTypePostgreSQL):
		dialect = postgres.New(postgres.Config{DSN: dsn, PreferSimpleProtocol: true})
	case common.UsingMainDatabase(common.DatabaseTypeMySQL):
		dialect = mysql.Open(dsn)
	default:
		dialect = sqlite.Open(dsn)
	}
	db, err := gorm.Open(dialect, &gorm.Config{})
	require.NoError(t, err)
	oldDB, oldLogDB := DB, LOG_DB
	DB, LOG_DB = db, db
	t.Cleanup(func() { DB, LOG_DB = oldDB, oldLogDB; sqlDB, _ := db.DB(); _ = sqlDB.Close() })
	require.True(t, db.Migrator().HasTable("top_ups"), "initialize this database with the released image first")
	require.NoError(t, db.Table("activity_products").Create(map[string]any{"id": 987654, "name": "Released product", "price": 17, "stock": 4, "active": true, "version": 3, "limit_per_user": 2, "valid_days": 30}).Error)
	require.NoError(t, db.Table("top_ups").Where("trade_no = ?", "activity-upgrade-seed").Delete(nil).Error)
	require.NoError(t, db.Table("top_ups").Create(map[string]any{"user_id": 987654, "trade_no": "activity-upgrade-seed", "money": 12.34, "amount": 123, "status": "success", "payment_provider": "alipay_f2f", "payment_method": "alipay", "complete_time": time.Now().Unix()}).Error)
	require.NoError(t, db.Table("activity_accounts").Create(map[string]any{"user_id": 987654, "points": 123, "coins": 45, "eligible": true, "eligibility_date": "2026-12-03"}).Error)
	require.NoError(t, db.Table("activity_configs").Create(map[string]any{"id": 55, "enabled": true, "draw_enabled": true, "shop_enabled": true, "version": 10, "quota_per_balance": 1000, "weights": "[0,10000,0,0,0,0,0,0,0,0]"}).Error)
	for range 2 {
		require.NoError(t, migrateDB())
		require.NoError(t, migrateLOGDB())
	}
	var order TopUp
	var upgradedProduct ActivityProduct
	require.NoError(t, db.First(&upgradedProduct, 987654).Error)
	assert.Zero(t, upgradedProduct.Priority)
	assert.EqualValues(t, 17, upgradedProduct.Price)
	assert.EqualValues(t, 4, upgradedProduct.Stock)
	assert.EqualValues(t, 3, upgradedProduct.Version)
	assert.True(t, upgradedProduct.Active)
	var upgradedAccount ActivityAccount
	require.NoError(t, db.First(&upgradedAccount, 987654).Error)
	assert.EqualValues(t, 123, upgradedAccount.Points)
	assert.EqualValues(t, 45, upgradedAccount.Coins)
	assert.True(t, upgradedAccount.Eligible)
	assert.Nil(t, upgradedAccount.EligibilityCents, "legacy eligibility has no paid snapshot")
	var upgradedConfig ActivityConfig
	require.NoError(t, db.First(&upgradedConfig, 55).Error)
	assert.True(t, upgradedConfig.Enabled)
	assert.False(t, upgradedConfig.CheckinPaused)
	assert.Zero(t, upgradedConfig.BudgetBalance)
	assert.Zero(t, upgradedConfig.BudgetPoints)
	assert.Zero(t, upgradedConfig.BudgetCoins)
	assert.True(t, db.Migrator().HasIndex(&ActivityEntry{}, "idx_activity_entry_time"))
	assert.True(t, db.Migrator().HasIndex(&ActivityWalletCredit{}, "idx_activity_wallet_credit_user_time"))
	require.NoError(t, db.Where("trade_no = ?", "activity-upgrade-seed").First(&order).Error)
	assert.Equal(t, 12.34, order.Money)
	assert.EqualValues(t, 123, order.Amount)
	assert.Equal(t, 987654, order.UserId)
	duplicate := order
	duplicate.Id = 0
	require.Error(t, db.Create(&duplicate).Error)
	for _, item := range []struct {
		table any
		index string
	}{{&ActivityDraw{}, "idx_activity_draw_request"}, {&ActivityOrder{}, "idx_activity_order_request"}, {&ActivityDailyUsage{}, "idx_activity_usage_user_date"}} {
		assert.True(t, db.Migrator().HasIndex(item.table, item.index))
	}
}

func TestActivityExpiredOrderReturnsCoinsOnceDuringConcurrentClose(t *testing.T) {
	user, _ := activityFixture(t)
	product, err := SaveActivityProduct(ActivityProduct{Name: "Expiring", Price: 30, Stock: 1, LimitPerUser: 1, ValidDays: 1, Active: true})
	require.NoError(t, err)
	order, err := RedeemActivityProduct(user.Id, product.ID, 30, "expiring-order-key")
	require.NoError(t, err)
	require.NoError(t, DB.Model(order).Update("expires_at", time.Now().Unix()-1).Error)
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for _, action := range []string{"expired", "cancelled"} {
		wg.Go(func() { results <- CloseActivityOrder(order.ID, 1, action) })
	}
	wg.Wait()
	close(results)
	successes := 0
	for err := range results {
		if err == nil {
			successes++
		}
	}
	assert.GreaterOrEqual(t, successes, 1)
	require.Error(t, CloseActivityOrder(order.ID, 1, "redeemed"))
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 100, account.Coins)
	require.NoError(t, DB.First(&product, product.ID).Error)
	assert.Equal(t, 1, product.Stock)
	var count int64
	require.NoError(t, DB.Model(&ActivityEntry{}).Where("source = ?", "redemption_refund").Count(&count).Error)
	assert.EqualValues(t, 1, count)
}

func TestActivityJackpotAndWalletFailureRollBackWholeDraw(t *testing.T) {
	user, config := activityFixture(t)
	config.Weights = `[0,0,0,0,0,0,0,0,0,10000]`
	require.NoError(t, DB.Save(&config).Error)
	require.NoError(t, DB.Model(&User{}).Where("id = ?", user.Id).Update("quota", common.MaxWalletQuota).Error)
	_, err := ActivityDraws(user.Id, "jackpot-request-key", 1)
	require.Error(t, err)
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.EqualValues(t, 2000, account.Points)
	assert.Zero(t, account.DrawCount)
	assert.Zero(t, account.Pity)
	var count int64
	require.NoError(t, DB.Model(&ActivityEntry{}).Count(&count).Error)
	assert.Zero(t, count)
	require.NoError(t, DB.Model(&User{}).Where("id = ?", user.Id).Update("quota", 0).Error)
	draws, err := ActivityDraws(user.Id, "jackpot-request-key", 1)
	require.NoError(t, err)
	draw := draws[0]
	assert.Equal(t, "balance10", draw.Prize)
	assert.Equal(t, 10000, draw.Quota)
}

// Opt-in representative daily aggregation: 200,000 durable request logs, 100
// users. Assert exact rewards and bounded ledger writes, rather than timing gates.
func TestActivityDailyProductionVolume(t *testing.T) {
	if os.Getenv("ACTIVITY_VOLUME_TEST") != "1" {
		t.Skip("set ACTIVITY_VOLUME_TEST=1 on a disposable database")
	}
	_, config := activityFixture(t)
	oldLog := LOG_DB
	if dsn := os.Getenv("ACTIVITY_SEPARATE_LOG_DSN"); dsn != "" {
		var err error
		LOG_DB, err = gorm.Open(postgres.New(postgres.Config{DSN: dsn, PreferSimpleProtocol: true}), &gorm.Config{})
		require.NoError(t, err)
		t.Cleanup(func() { sqlDB, _ := LOG_DB.DB(); _ = sqlDB.Close(); LOG_DB = oldLog })
		require.NoError(t, LOG_DB.AutoMigrate(&Log{}))
		require.NoError(t, LOG_DB.Session(&gorm.Session{AllowGlobalUpdate: true}).Delete(&Log{}).Error)
	}
	now := time.Now().In(activityZone)
	day := time.Date(now.Year(), now.Month(), now.Day()-1, 0, 0, 0, 0, activityZone)
	users := make([]User, 100)
	for i := range users {
		users[i] = User{Username: fmt.Sprintf("volume-%d", i), AffCode: fmt.Sprintf("v%05d", i), Status: common.UserStatusEnabled}
	}
	require.NoError(t, DB.Create(&users).Error)
	for batch := range 200 {
		logs := make([]Log, 1000)
		for i := range logs {
			n := batch*1000 + i
			logs[i] = Log{UserId: users[n%100].Id, CreatedAt: day.Unix() + int64(n%86400), Type: LogTypeConsume, Quota: 600, Other: `{"billing_source":"wallet"}`, RequestId: fmt.Sprintf("activity-volume-%d", n)}
		}
		require.NoError(t, LOG_DB.CreateInBatches(logs, 1000).Error)
	}
	started := time.Now()
	require.NoError(t, SettleActivityDay(config, day))
	t.Logf("200000 logs, 100 users: aggregation took %s", time.Since(started))
	require.NoError(t, SettleActivityDay(config, day))
	var count int64
	require.NoError(t, DB.Model(&ActivityEntry{}).Where("source = ?", "daily_usage").Count(&count).Error)
	assert.EqualValues(t, 100, count)
	var accounts []ActivityAccount
	require.NoError(t, DB.Where("coins > ?", 100).Find(&accounts).Error)
	require.Len(t, accounts, 100)
	for _, account := range accounts {
		assert.EqualValues(t, 1200, account.Coins)
	}
}

func TestActivityProductPriority(t *testing.T) {
	activityFixture(t)
	first, err := SaveActivityProduct(ActivityProduct{Name: "First", Price: 20, Stock: 4, LimitPerUser: 1, ValidDays: 30, Active: true})
	require.NoError(t, err)
	second, err := SaveActivityProduct(ActivityProduct{Name: "Second", Price: 30, Stock: 3, LimitPerUser: 1, ValidDays: 30, Active: true})
	require.NoError(t, err)
	hidden, err := SaveActivityProduct(ActivityProduct{Name: "Hidden", Price: 40, Stock: 2, LimitPerUser: 1, ValidDays: 30, Priority: 100})
	require.NoError(t, err)
	rows, err := ListActivityProducts(false)
	require.NoError(t, err)
	require.Len(t, rows, 2)
	assert.Equal(t, []int64{second.ID, first.ID}, []int64{rows[0].ID, rows[1].ID})
	stale := first
	first.Priority = 50
	first, err = SaveActivityProduct(first)
	require.NoError(t, err)
	rows, err = ListActivityProducts(false)
	require.NoError(t, err)
	assert.Equal(t, first.ID, rows[0].ID)
	rows, err = ListActivityProducts(true)
	require.NoError(t, err)
	require.Len(t, rows, 3)
	assert.Equal(t, []int64{hidden.ID, first.ID, second.ID}, []int64{rows[0].ID, rows[1].ID, rows[2].ID})
	stale.Priority = 500
	_, err = SaveActivityProduct(stale)
	require.ErrorContains(t, err, "Product changed")
	first.Priority = 0
	first, err = SaveActivityProduct(first)
	require.NoError(t, err)
	rows, err = ListActivityProducts(false)
	require.NoError(t, err)
	assert.Equal(t, second.ID, rows[0].ID)
	var saved ActivityProduct
	require.NoError(t, DB.First(&saved, first.ID).Error)
	assert.Zero(t, saved.Priority)
	assert.EqualValues(t, 20, saved.Price)
	assert.EqualValues(t, 4, saved.Stock)
	for _, priority := range []int{-1, 1000001} {
		first.Priority = priority
		_, err = SaveActivityProduct(first)
		require.ErrorContains(t, err, "Invalid product settings")
	}
}
