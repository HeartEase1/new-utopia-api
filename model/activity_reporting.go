package model

import (
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

// Recovery is read-only and remains available when new purchases are paused.
func GetActivityResult(userID int, kind, key string) (any, error) {
	switch kind {
	case "draw":
		keys, err := activityDrawKeys(key, ActivityBatchSize)
		if err != nil {
			return nil, err
		}
		rows := []ActivityDraw{}
		err = DB.Where("user_id = ? AND request_key IN ?", userID, append(keys, key)).Order("id").Limit(ActivityBatchSize).Find(&rows).Error
		if err != nil || len(rows) == 0 {
			return nil, err
		}
		return rows, nil
	case "redeem":
		if len(key) < 16 || len(key) > 64 {
			return nil, common.NewMessage("Invalid request key")
		}
		var order ActivityOrder
		err := DB.Where("user_id = ? AND request_key = ?", userID, key).First(&order).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return &order, err
	default:
		return nil, common.NewMessage("Invalid parameters")
	}
}

type ActivityDetail struct {
	Entries []ActivityEntry `json:"entries"`
	Draws   []ActivityDraw  `json:"draws"`
	Orders  []ActivityOrder `json:"orders"`
}

// Resolve the requested record under the caller's scope before following any
// references. Even administrators never receive usable redemption codes here.
func GetActivityDetail(userID int, admin bool, kind string, id int64) (ActivityDetail, error) {
	result := ActivityDetail{Entries: []ActivityEntry{}, Draws: []ActivityDraw{}, Orders: []ActivityOrder{}}
	query := DB.Where("id = ?", id)
	if !admin {
		query = query.Where("user_id = ?", userID)
	}
	var reference, source string
	switch kind {
	case "entries":
		var row ActivityEntry
		if err := query.First(&row).Error; err != nil {
			return result, err
		}
		userID, reference, source = row.UserID, row.Reference, row.Source
		result.Entries = append(result.Entries, row)
	case "draws":
		var row ActivityDraw
		if err := query.First(&row).Error; err != nil {
			return result, err
		}
		userID, reference, source = row.UserID, row.RequestKey, "draw_prize"
	case "orders":
		var row ActivityOrder
		if err := query.First(&row).Error; err != nil {
			return result, err
		}
		userID, reference, source = row.UserID, row.RequestKey, "redemption"
	default:
		return result, common.NewMessage("Invalid parameters")
	}
	refs := []string{reference}
	var sources []string
	switch source {
	case "draw_cost", "draw_prize":
		sources = []string{"draw_cost", "draw_prize"}
		base, _, _ := strings.Cut(reference, "#")
		keys, err := activityDrawKeys(base, ActivityBatchSize)
		if err != nil {
			return result, err
		}
		refs = append([]string{base}, keys...)
		if err := DB.Where("user_id = ? AND request_key IN ?", userID, refs).Order("id").Limit(ActivityBatchSize).Find(&result.Draws).Error; err != nil {
			return result, err
		}
	case "redemption", "redemption_refund":
		sources = []string{"redemption", "redemption_refund"}
		if err := DB.Where("user_id = ? AND request_key = ?", userID, reference).Limit(1).Find(&result.Orders).Error; err != nil {
			return result, err
		}
		if admin {
			for i := range result.Orders {
				result.Orders[i].Code = ""
			}
		}
	default:
		return result, nil
	}
	err := DB.Where("user_id = ? AND reference IN ? AND source IN ?", userID, refs, sources).Order("id").Limit(ActivityBatchSize + 2).Find(&result.Entries).Error
	return result, err
}

type ActivityDailySummary struct {
	Date          string              `json:"date"`
	UpdatedAt     int64               `json:"updated_at"`
	Points        int64               `json:"points"`
	Coins         int64               `json:"coins"`
	PendingOrders int64               `json:"pending_orders"`
	Draws         []ActivityDrawTotal `json:"draws"`
	Holdings      ActivityHoldings    `json:"holdings"`
}

type ActivityHoldings struct {
	Points int64 `json:"points"`
	Coins  int64 `json:"coins"`
}

type ActivityUserHoldings struct {
	UserID   int    `json:"user_id"`
	Username string `json:"username"`
	ActivityHoldings
}

func GetActivityUserHoldings(userID int) (ActivityUserHoldings, error) {
	var result ActivityUserHoldings
	err := DB.Model(&User{}).Select("users.id AS user_id, users.username, COALESCE(a.points, 0) AS points, COALESCE(a.coins, 0) AS coins").
		Joins("LEFT JOIN activity_accounts AS a ON a.user_id = users.id").Where("users.id = ?", userID).Take(&result).Error
	return result, err
}

type ActivityDrawTotal struct {
	Guaranteed bool  `json:"guaranteed"`
	Count      int64 `json:"count"`
	Quota      int64 `json:"quota"`
}

const activityHoldingsTTL = time.Hour

// Both snapshots are guarded by activitySummaryMu.
var activitySummaryMu sync.Mutex
var activitySummaryCache ActivityDailySummary
var activityHoldingsCache struct {
	value     ActivityHoldings
	updatedAt time.Time
}

// One bounded aggregation per minute per instance, only when an administrator
// opens the overview. No model request or ordinary activity visit triggers it.
func GetActivityDailySummary() (ActivityDailySummary, error) {
	activitySummaryMu.Lock()
	defer activitySummaryMu.Unlock()
	now := time.Now().In(activityZone)
	date := now.Format("2006-01-02")
	if activitySummaryCache.Date == date && now.Unix()-activitySummaryCache.UpdatedAt < 60 {
		return activitySummaryCache, nil
	}
	result := ActivityDailySummary{Date: date, UpdatedAt: now.Unix(), Draws: []ActivityDrawTotal{}}
	start := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, activityZone).Unix()
	var entries []struct {
		Asset string
		Total int64
	}
	err := DB.Model(&ActivityEntry{}).Select("asset, COALESCE(SUM(delta), 0) AS total").
		Where("created_at >= ? AND created_at <= ? AND delta > 0 AND source <> ?", start, now.Unix(), "redemption_refund").Group("asset").Scan(&entries).Error
	if err != nil {
		return result, err
	}
	for _, entry := range entries {
		if entry.Asset == "points" {
			result.Points = entry.Total
		}
		if entry.Asset == "coins" {
			result.Coins = entry.Total
		}
	}
	err = DB.Model(&ActivityDraw{}).Select("guaranteed, COUNT(*) AS count, COALESCE(SUM(quota), 0) AS quota").
		Where("created_at >= ? AND created_at <= ?", start, now.Unix()).Group("guaranteed").Scan(&result.Draws).Error
	if err != nil {
		return result, err
	}
	if err = DB.Model(&ActivityOrder{}).Where("status = ?", "pending").Count(&result.PendingOrders).Error; err != nil {
		return result, err
	}
	if now.Sub(activityHoldingsCache.updatedAt) >= activityHoldingsTTL {
		// Sum spendable holdings of existing users without letting a refund debt
		// reduce the amount other users hold.
		var holdings ActivityHoldings
		err = DB.Model(&ActivityAccount{}).
			Select("COALESCE(SUM(CASE WHEN points > 0 THEN points ELSE 0 END), 0) AS points, COALESCE(SUM(CASE WHEN coins > 0 THEN coins ELSE 0 END), 0) AS coins").
			Joins("JOIN (?) AS u ON u.id = activity_accounts.user_id", DB.Model(&User{}).Select("id")).Scan(&holdings).Error
		if err != nil {
			return result, err
		}
		activityHoldingsCache.value = holdings
		activityHoldingsCache.updatedAt = now
	}
	result.Holdings = activityHoldingsCache.value
	activitySummaryCache = result
	return result, nil
}
