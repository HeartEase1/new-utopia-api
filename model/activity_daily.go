package model

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type ActivityDailyUsage struct {
	BaseQuota int64  `json:"-"`
	ID        int64  `json:"id" gorm:"primaryKey"`
	UserID    int    `json:"user_id" gorm:"uniqueIndex:idx_activity_usage_user_date,priority:1"`
	Date      string `json:"date" gorm:"size:10;uniqueIndex:idx_activity_usage_user_date,priority:2;index"`
	Quota     int64  `json:"quota"`
	Coins     int64  `json:"coins"`
	UpdatedAt int64  `json:"updated_at"`
}

type ActivityDailyRun struct {
	Date         string `gorm:"size:10;primaryKey"`
	Complete     bool
	LogsComplete bool
	LeaseUntil   int64
	LeaseToken   string `gorm:"size:48"`
	Version      int64
}

var activityDailyMu sync.Mutex

// Rows are streamed once per day, using the existing created_at/type index in
// the configured log database, including ClickHouse. No request-time reward
// writes are added. Successful task quotas come from their durable task rows.
func activityDayTotals(config ActivityConfig, start time.Time, logsComplete bool) (map[int]int64, map[int]int64, error) {
	end := start.AddDate(0, 0, 1).Unix()
	from := max(start.Unix(), config.EnabledAt)
	totals := make(map[int]int64)
	base := make(map[int]int64)
	if !logsComplete {
		rows, err := LOG_DB.Model(&Log{}).Select("user_id, quota, type, other").Where("created_at >= ? AND created_at < ? AND type IN ?", from, end, []int{LogTypeConsume, LogTypeRefund}).Rows()
		if err != nil {
			return nil, nil, err
		}
		for rows.Next() {
			var log Log
			if err = LOG_DB.ScanRows(rows, &log); err != nil {
				rows.Close()
				return nil, nil, err
			}
			var other struct {
				SettlementFailed bool   `json:"activity_settlement_failed"`
				BillingSource    string `json:"billing_source"`
				TaskID           string `json:"task_id"`
				SubscriptionID   int64  `json:"subscription_id"`
			}
			if log.Other != "" && common.UnmarshalJsonStr(log.Other, &other) != nil {
				rows.Close()
				return nil, nil, fmt.Errorf("invalid billing metadata during activity aggregation")
			}
			if other.SettlementFailed || other.BillingSource == "subscription" || other.SubscriptionID > 0 || other.TaskID != "" {
				continue
			}
			quota := int64(log.Quota)
			if log.Type == LogTypeRefund {
				quota = -quota
			}
			if quota > int64(common.MaxWalletQuota) || quota < -int64(common.MaxWalletQuota) || totals[log.UserId] > int64(common.MaxWalletQuota)-max(quota, 0) || totals[log.UserId] < -int64(common.MaxWalletQuota)-min(quota, 0) {
				rows.Close()
				return nil, nil, fmt.Errorf("daily activity quota overflow")
			}
			totals[log.UserId] += quota
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, nil, err
		}
		for id, quota := range totals {
			base[id] = quota
		}
	} else {
		var previous []ActivityDailyUsage
		if err := DB.Where("date = ?", start.Format("2006-01-02")).Find(&previous).Error; err != nil {
			return nil, nil, err
		}
		for _, usage := range previous {
			totals[usage.UserID] = usage.BaseQuota
			base[usage.UserID] = usage.BaseQuota
		}
	}
	rows, err := DB.Model(&Task{}).Select("user_id, quota, private_data").Where("finish_time >= ? AND finish_time < ? AND status = ?", from, end, TaskStatusSuccess).Rows()
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var task Task
		if err = DB.ScanRows(rows, &task); err != nil {
			rows.Close()
			return nil, nil, err
		}
		if task.PrivateData.BillingSource == "subscription" || task.PrivateData.SubscriptionId > 0 {
			continue
		}
		if task.Quota < 0 || int64(task.Quota) > int64(common.MaxWalletQuota) || totals[task.UserId] > int64(common.MaxWalletQuota)-int64(task.Quota) {
			rows.Close()
			return nil, nil, fmt.Errorf("daily activity quota overflow")
		}
		totals[task.UserId] += int64(task.Quota)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, nil, err
	}
	var mjTotals []struct {
		UserID int
		Quota  int64
	}
	if err = DB.Model(&Midjourney{}).Select("user_id, SUM(quota) AS quota").Where("finish_time >= ? AND finish_time < ? AND status = ?", from*1000, end*1000, "SUCCESS").Group("user_id").Scan(&mjTotals).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range mjTotals {
		if row.Quota < 0 || row.Quota > int64(common.MaxWalletQuota) || totals[row.UserID] > int64(common.MaxWalletQuota)-row.Quota {
			return nil, nil, errors.New("daily activity quota overflow")
		}
		totals[row.UserID] += row.Quota
	}
	return totals, base, nil
}

func SettleActivityDay(config ActivityConfig, start time.Time) error {
	if config.QuotaPerBalance <= 0 {
		return common.NewMessage("Invalid activity balance conversion")
	}
	start = start.In(activityZone)
	start = time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, activityZone)
	if start.AddDate(0, 0, 1).After(time.Now()) || config.EnabledAt == 0 {
		return errors.New("activity day is not closed")
	}
	date := start.Format("2006-01-02")
	run := ActivityDailyRun{Date: date}
	if err := DB.Clauses(clause.OnConflict{DoNothing: true}).Create(&run).Error; err != nil {
		return err
	}
	if err := DB.First(&run, "date = ?", date).Error; err != nil {
		return err
	}
	if run.Complete {
		return nil
	}
	token, err := activityCode()
	if err != nil {
		return err
	}
	acquired := DB.Model(&ActivityDailyRun{}).Where("date = ? AND lease_until < ?", date, time.Now().Unix()).Updates(map[string]any{"lease_token": token, "lease_until": time.Now().Add(5 * time.Minute).Unix()})
	if acquired.Error != nil {
		return acquired.Error
	}
	if acquired.RowsAffected != 1 {
		return nil
	}
	defer DB.Model(&ActivityDailyRun{}).Where("date = ? AND lease_token = ?", date, token).Updates(map[string]any{"lease_until": 0, "lease_token": ""})
	if err := DB.First(&run, "date = ?", date).Error; err != nil {
		return err
	}
	totals, base, err := activityDayTotals(config, start, run.LogsComplete)
	if err != nil {
		return err
	}
	// Include previous recipients so a refunded task can bring a day back to zero.
	var previous []ActivityDailyUsage
	if err = DB.Where("date = ?", date).Find(&previous).Error; err != nil {
		return err
	}
	for _, usage := range previous {
		if _, ok := totals[usage.UserID]; !ok {
			totals[usage.UserID] = 0
		}
	}
	for userID, quota := range totals {
		err = DB.Transaction(func(tx *gorm.DB) error {
			var current ActivityDailyRun
			if err := lockForUpdate(tx).First(&current, "date = ?", date).Error; err != nil {
				return err
			}
			if current.LeaseToken != token || current.Version != run.Version || current.LeaseUntil < time.Now().Unix() {
				return errors.New("activity aggregation changed; retry required")
			}
			if err := tx.Model(&current).Update("lease_until", time.Now().Add(5*time.Minute).Unix()).Error; err != nil {
				return err
			}
			account, err := activityAccount(tx, userID)
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil
			}
			if err != nil {
				return err
			}
			var usage ActivityDailyUsage
			err = tx.Where("user_id = ? AND date = ?", userID, date).First(&usage).Error
			if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
				return err
			}
			// Reconcile only newly settled units. A retry after a group change
			// must not award units skipped earlier or claw back an unrelated day.
			delta := max(quota, 0)/config.QuotaPerBalance - max(usage.Quota, 0)/config.QuotaPerBalance
			delta = max(delta, -usage.Coins)
			if !account.participantGroup {
				delta = min(delta, 0)
			}
			usage.BaseQuota = base[userID]
			usage.UserID, usage.Date, usage.Quota, usage.Coins, usage.UpdatedAt = userID, date, quota, usage.Coins+delta, time.Now().Unix()
			if err = tx.Save(&usage).Error; err != nil {
				return err
			}
			if delta == 0 {
				return nil
			}
			return activityChange(tx, account, "coins", delta, "daily_usage", date)
		})
		if err != nil {
			return err
		}
	}
	return DB.Model(&ActivityDailyRun{}).Where("date = ? AND version = ? AND lease_token = ?", date, run.Version, token).Updates(map[string]any{"complete": true, "logs_complete": true}).Error
}

// Task changes mark both old and new finish days inside the task transaction.
func activityTaskUpdate(task *Task, mutate func(*gorm.DB) (int64, error)) (int64, error) {
	if !activityStarted.Load() {
		return mutate(DB)
	}
	var changed int64
	err := DB.Transaction(func(tx *gorm.DB) error {
		var before Task
		if err := lockForUpdate(tx).Select("id", "finish_time", "quota", "status").First(&before, task.ID).Error; err != nil {
			return err
		}
		var err error
		changed, err = mutate(tx)
		if err != nil || changed == 0 {
			return err
		}
		if before.Quota == task.Quota && before.Status == task.Status && before.FinishTime == task.FinishTime {
			return nil
		}
		return markActivityDaysDirty(tx, before.FinishTime, task.FinishTime)
	})
	return changed, err
}

func RunActivityMaintenance() error {
	activityDailyMu.Lock()
	defer activityDailyMu.Unlock()
	config, err := GetActivityConfig()
	if err != nil {
		return err
	}
	var expired []ActivityOrder
	if err = DB.Where("status = ? AND expires_at <= ?", "pending", time.Now().Unix()).Order("id").Limit(100).Find(&expired).Error; err != nil {
		return err
	}
	for _, order := range expired {
		if err = CloseActivityOrder(order.ID, 0, "expired"); err != nil {
			return err
		}
	}
	if config.EnabledAt == 0 {
		return nil
	}
	now := time.Now().In(activityZone)
	// Leave ten minutes for in-flight log writes at the day boundary.
	if now.Hour() == 0 && now.Minute() < 10 {
		return nil
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, activityZone)
	first := time.Unix(config.EnabledAt, 0).In(activityZone)
	first = time.Date(first.Year(), first.Month(), first.Day(), 0, 0, 0, 0, activityZone)
	var runs []ActivityDailyRun
	if err = DB.Where("date >= ? AND date < ?", first.Format("2006-01-02"), today.Format("2006-01-02")).Find(&runs).Error; err != nil {
		return err
	}
	completed := make(map[string]bool, len(runs))
	for _, run := range runs {
		completed[run.Date] = run.Complete
	}
	start := first
	processed := 0
	for start.Before(today) && processed < 10 {
		if !completed[start.Format("2006-01-02")] {
			if err = SettleActivityDay(config, start); err != nil {
				return err
			}
			processed++
		}
		start = start.AddDate(0, 0, 1)
	}
	return nil
}

// Never delete a day's source logs until its synchronous consumption snapshot is durable.
func activityLogCleanupCutoff(target int64) (int64, error) {
	if !activityStarted.Load() {
		return target, nil
	}
	config, err := GetActivityConfig()
	if err != nil {
		return 0, err
	}
	first := time.Unix(config.EnabledAt, 0).In(activityZone)
	first = time.Date(first.Year(), first.Month(), first.Day(), 0, 0, 0, 0, activityZone)
	var runs []ActivityDailyRun
	if err = DB.Where("date >= ? AND logs_complete = ?", first.Format("2006-01-02"), true).Order("date").Find(&runs).Error; err != nil {
		return 0, err
	}
	for _, run := range runs {
		if run.Date != first.Format("2006-01-02") {
			break
		}
		first = first.AddDate(0, 0, 1)
	}
	return min(target, first.Unix()), nil
}

func StartActivityMaintenance(ctx context.Context) {
	activitySchemaReady.Store(true)
	config, err := GetActivityConfig()
	if err == nil {
		activityStarted.Store(config.EnabledAt > 0)
	}
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			if err := RunActivityMaintenance(); err != nil {
				common.SysError(fmt.Sprintf("activity maintenance failed: %v", err))
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}

// Both task stores use the same durable day invalidation, within their update transaction.
func markActivityDaysDirty(tx *gorm.DB, timestamps ...int64) error {
	today := time.Now().In(activityZone).Format("2006-01-02")
	dates := map[string]bool{}
	for _, stamp := range timestamps {
		if stamp <= 0 {
			continue
		}
		date := time.Unix(stamp, 0).In(activityZone).Format("2006-01-02")
		if date >= today || dates[date] {
			continue
		}
		dates[date] = true
		run := ActivityDailyRun{Date: date}
		if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "date"}}, DoUpdates: clause.Assignments(map[string]any{"complete": false, "version": gorm.Expr("activity_daily_runs.version + 1")})}).Create(&run).Error; err != nil {
			return err
		}
	}
	return nil
}

func activityMidjourneyUpdate(task *Midjourney, mutate func(*gorm.DB) (int64, error)) (int64, error) {
	if !activityStarted.Load() {
		return mutate(DB)
	}
	var changed int64
	err := DB.Transaction(func(tx *gorm.DB) error {
		var before Midjourney
		if err := lockForUpdate(tx).Select("id", "finish_time", "quota", "status").First(&before, task.Id).Error; err != nil {
			return err
		}
		var err error
		changed, err = mutate(tx)
		if err != nil || changed == 0 {
			return err
		}
		if before.Quota == task.Quota && before.Status == task.Status && before.FinishTime == task.FinishTime {
			return nil
		}
		return markActivityDaysDirty(tx, before.FinishTime/1000, task.FinishTime/1000)
	})
	return changed, err
}
