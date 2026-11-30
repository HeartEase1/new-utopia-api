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
	tables := []any{&ActivityConfig{}, &ActivityAccount{}, &ActivityEntry{}, &ActivityDraw{}, &ActivityPayment{}, &ActivityProduct{}, &ActivityOrder{}, &ActivityDailyUsage{}, &ActivityDailyRun{}, &Checkin{}, &Midjourney{}}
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
	draw, err := ActivityDrawOnce(user.Id, "guaranteed-request-1")
	require.NoError(t, err)
	assert.Equal(t, "balance1", draw.Prize)
	assert.True(t, draw.Guaranteed)
	assert.Equal(t, 1000, draw.Quota)
	replay, err := ActivityDrawOnce(user.Id, "guaranteed-request-1")
	require.NoError(t, err)
	assert.Equal(t, draw.ID, replay.ID)
	cached, err := common.RDB.HGet(t.Context(), getUserCacheKey(user.Id), "Quota").Int64()
	require.NoError(t, err)
	assert.EqualValues(t, 21000, cached, "retain the 80000 reserved by running requests")
	var current User
	require.NoError(t, DB.First(&current, user.Id).Error)
	assert.Equal(t, 101000, current.Quota)
	for i := range 4 {
		_, err = ActivityDrawOnce(user.Id, fmt.Sprintf("normal-request-%04d", i))
		require.NoError(t, err)
	}
	_, err = ActivityDrawOnce(user.Id, "sixth-request-fails")
	require.Error(t, err)
	var account ActivityAccount
	require.NoError(t, DB.First(&account, user.Id).Error)
	assert.Equal(t, 5, account.DrawCount)
	assert.EqualValues(t, 1500, account.Points)
	assert.Equal(t, 4, account.Pity)
	config.DrawEnabled = false
	require.NoError(t, DB.Save(&config).Error)
	replay, err = ActivityDrawOnce(user.Id, "guaranteed-request-1")
	require.NoError(t, err)
	assert.Equal(t, draw.ID, replay.ID)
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
	require.NoError(t, DB.Model(&ActivityAccount{}).Where("user_id = ?", user.Id).Updates(map[string]any{"draw_count": 4, "draw_date": time.Now().In(activityZone).Format("2006-01-02")}).Error)
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for i := range 2 {
		wg.Go(func() { _, err := ActivityDrawOnce(user.Id, fmt.Sprintf("concurrent-draw-%d", i)); results <- err })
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
	require.NoError(t, db.Table("top_ups").Where("trade_no = ?", "activity-upgrade-seed").Delete(nil).Error)
	require.NoError(t, db.Table("top_ups").Create(map[string]any{"user_id": 987654, "trade_no": "activity-upgrade-seed", "money": 12.34, "amount": 123, "status": "success", "payment_provider": "alipay_f2f", "payment_method": "alipay", "complete_time": time.Now().Unix()}).Error)
	for range 2 {
		require.NoError(t, migrateDB())
		require.NoError(t, migrateLOGDB())
	}
	var order TopUp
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
	_, err := ActivityDrawOnce(user.Id, "jackpot-request-key")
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
	draw, err := ActivityDrawOnce(user.Id, "jackpot-request-key")
	require.NoError(t, err)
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
