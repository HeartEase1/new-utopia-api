package model

import (
	"sync"
	"sync/atomic"
	"time"
)

// Prizes shown in the public winners feed. Common prizes would flood it and
// hide the rare ones, so only these are announced.
var ActivityShowcasePrizes = []string{"balance10", "balance1", "balance01", "coins_large", "points200"}

// ActivityWinner is a public feed row. It deliberately carries no user ID or
// raw name; the name is masked on the server.
type ActivityWinner struct {
	ID     int64  `json:"id"`
	Name   string `json:"name"`
	Prize  string `json:"prize"`
	Amount int64  `json:"amount"`
	Quota  int    `json:"quota"`
}

type ActivityWinners struct {
	Winners []ActivityWinner `json:"winners"`
	// Balance prizes in the same 30-day window, shown when the feed is empty.
	BalanceCount int64 `json:"balance_count"`
}

type activityWinnersEntry struct {
	value     ActivityWinners
	expiresAt time.Time
}

const activityWinnersWindow = 30 * 24 * time.Hour

// One shared result per instance for 60 seconds, however many users poll it.
// A showcase draw clears it so the winner sees the feed update right away.
var activityWinnersCache atomic.Pointer[activityWinnersEntry]
var activityWinnersMu sync.Mutex

// MaskActivityName keeps the first and last character and hides the length,
// so a short name cannot be recovered from the number of asterisks.
func MaskActivityName(name string) string {
	runes := []rune(name)
	switch {
	case len(runes) == 0:
		return "***"
	case len(runes) <= 2:
		return string(runes[0]) + "***"
	default:
		return string(runes[0]) + "***" + string(runes[len(runes)-1])
	}
}

func GetActivityWinners() (ActivityWinners, error) {
	if entry := activityWinnersCache.Load(); entry != nil && time.Now().Before(entry.expiresAt) {
		return entry.value, nil
	}
	activityWinnersMu.Lock()
	defer activityWinnersMu.Unlock()
	if entry := activityWinnersCache.Load(); entry != nil && time.Now().Before(entry.expiresAt) {
		return entry.value, nil
	}
	since := time.Now().Add(-activityWinnersWindow).Unix()
	var rows []struct {
		ID          int64
		Prize       string
		Amount      int64
		Quota       int
		Username    string
		DisplayName string
	}
	err := DB.Table("activity_draws").
		Select("activity_draws.id, activity_draws.prize, activity_draws.amount, activity_draws.quota, users.username, users.display_name").
		Joins("JOIN users ON users.id = activity_draws.user_id").
		Where("activity_draws.created_at >= ? AND activity_draws.prize IN ?", since, ActivityShowcasePrizes).
		Order("activity_draws.id DESC").Limit(20).Scan(&rows).Error
	if err != nil {
		return ActivityWinners{}, err
	}
	result := ActivityWinners{Winners: make([]ActivityWinner, 0, len(rows))}
	for _, row := range rows {
		name := row.DisplayName
		if name == "" {
			name = row.Username
		}
		result.Winners = append(result.Winners, ActivityWinner{ID: row.ID, Name: MaskActivityName(name), Prize: row.Prize, Amount: row.Amount, Quota: row.Quota})
	}
	if err = DB.Model(&ActivityDraw{}).Where("created_at >= ? AND prize IN ?", since, []string{"balance01", "balance1", "balance10"}).Count(&result.BalanceCount).Error; err != nil {
		return ActivityWinners{}, err
	}
	activityWinnersCache.Store(&activityWinnersEntry{value: result, expiresAt: time.Now().Add(time.Minute)})
	return result, nil
}
