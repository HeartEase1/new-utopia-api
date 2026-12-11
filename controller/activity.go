package controller

import (
	"encoding/hex"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// Missing activity records are definite business failures, not an uncertain
// transaction result. Preserve all other errors for activityResponse to handle.
func activityRecordError(err error, message string) error {
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return common.NewMessage(message)
	}
	return err
}

func activityResponse(c *gin.Context, value any, err error) {
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiError(c, err)
			return
		}
		common.SysError("activity request failed: " + err.Error())
		common.ApiErrorStatus(c, http.StatusOK, common.NewMessage("Activity request failed; please retry"), gin.H{"uncertain": true})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "data": value})
}

func GetActivity(c *gin.Context) {
	config, err := model.GetActivityConfig()
	if err != nil {
		activityResponse(c, nil, err)
		return
	}
	account := model.ActivityAccount{UserID: c.GetInt("id")}
	var user model.User
	if err = model.DB.Select("group").First(&user, account.UserID).Error; err != nil {
		activityResponse(c, nil, err)
		return
	}
	err = model.DB.First(&account, account.UserID).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		err = nil
	}
	pool, poolErr := model.ActivityPool(config)
	if err == nil {
		err = poolErr
	}
	date := time.Now().In(time.FixedZone("Asia/Shanghai", 8*3600)).Format("2006-01-02")
	if account.DrawDate != date {
		account.DrawCount = 0
	}
	var claimed int64
	if err == nil {
		err = model.DB.Model(&model.Checkin{}).Where("user_id = ? AND checkin_date = ?", account.UserID, date).Count(&claimed).Error
	}
	checkedInToday := claimed > 0 || account.LastCheckin == date
	// Show the days already claimed in the running cycle. A streak that ended
	// before yesterday restarts at the next check-in, so nothing is claimed yet.
	claimedDays := account.Streak
	if account.LastCheckin == "" || (account.LastCheckin != date && account.LastCheckin != time.Now().In(time.FixedZone("Asia/Shanghai", 8*3600)).AddDate(0, 0, -1).Format("2006-01-02")) {
		claimedDays = 0
	}
	activityResponse(c, gin.H{
		"group_allowed":    user.Group == model.ActivityParticipantGroup,
		"account":          account,
		"config":           config,
		"prizes":           pool,
		"date":             date,
		"checked_in_today": checkedInToday,
		"checkin_claimed":  claimedDays,
		"rules": gin.H{
			"checkin_cycle":     model.ActivityCheckinCycle,
			"checkin_min":       model.ActivityCheckinMin,
			"checkin_max":       model.ActivityCheckinMax,
			"checkin_bonus_min": model.ActivityCheckinBonusMin,
			"checkin_bonus_max": model.ActivityCheckinBonusMax,
			"draw_cost":         model.ActivityDrawCost,
			"draw_limit":        model.ActivityDrawLimit,
			"batch_size":        model.ActivityBatchSize,
			"pity_after":        model.ActivityPityAfter,
			"points_per_cny":    model.ActivityPointsPerCNY,
			"eligibility_cents": model.ActivityEligibilityCents,
		},
	}, err)
}

func ActivityCheckin(c *gin.Context) {
	account, err := model.ActivityCheckin(c.GetInt("id"), time.Now())
	activityResponse(c, account, err)
}

func GetActivityDetail(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	result, err := model.GetActivityDetail(c.GetInt("id"), c.GetBool("activity_admin"), c.Param("kind"), id)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		common.ApiErrorT(c, "Record not found")
		return
	}
	activityResponse(c, result, err)
}

func ActivityDailySummary(c *gin.Context) {
	result, err := model.GetActivityDailySummary()
	activityResponse(c, result, err)
}

func GetActivityUserHoldings(c *gin.Context) {
	userID, err := strconv.Atoi(c.Query("user_id"))
	if err != nil || userID <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	result, err := model.GetActivityUserHoldings(userID)
	activityResponse(c, result, activityRecordError(err, "User does not exist"))
}

func GetActivityResult(c *gin.Context) {
	result, err := model.GetActivityResult(c.GetInt("id"), c.Param("kind"), c.Query("request_key"))
	activityResponse(c, result, err)
}

func ActivityDraw(c *gin.Context) {
	var request struct {
		RequestKey string `json:"request_key"`
		Count      int    `json:"count"`
	}
	if c.ShouldBindJSON(&request) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	if request.Count == 0 {
		request.Count = 1
	}
	if request.Count != 1 && request.Count != model.ActivityBatchSize {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	draws, err := model.ActivityDraws(c.GetInt("id"), request.RequestKey, request.Count)
	activityResponse(c, draws, err)
}

func GetActivityWinners(c *gin.Context) {
	winners, err := model.GetActivityWinners()
	activityResponse(c, winners, err)
}

func ActivityRedeem(c *gin.Context) {
	var request struct {
		RequestKey    string `json:"request_key"`
		ProductID     int64  `json:"product_id"`
		ExpectedPrice int64  `json:"expected_price"`
	}
	if c.ShouldBindJSON(&request) != nil || request.ProductID <= 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	order, err := model.RedeemActivityProduct(c.GetInt("id"), request.ProductID, request.ExpectedPrice, request.RequestKey)
	activityResponse(c, order, activityRecordError(err, "Product is unavailable"))
}

func GetActivityRecords(c *gin.Context) {
	admin := c.GetBool("activity_admin")
	userID := c.GetInt("id")
	if admin {
		userID, _ = strconv.Atoi(c.Query("user_id"))
	}
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	page = min(max(page, 1), 10000)
	query := model.DB
	if !admin || userID > 0 {
		query = query.Where("user_id = ?", userID)
	}
	query = query.Order("id DESC").Offset((page - 1) * 30).Limit(31)
	switch c.Param("kind") {
	case "entries":
		if asset := c.Query("asset"); asset == "points" || asset == "coins" {
			query = query.Where("asset = ?", asset)
		}
		if direction := c.Query("direction"); direction == "in" {
			query = query.Where("delta > 0")
		} else if direction == "out" {
			query = query.Where("delta < 0")
		}
		if source := c.Query("source"); len(source) > 0 && len(source) <= 32 {
			query = query.Where("source = ?", source)
		}
		if ref := c.Query("reference"); len(ref) > 0 && len(ref) <= 100 {
			query = query.Where("reference = ?", ref)
		}
		for _, bound := range []struct{ key, clause string }{{"start", "created_at >= ?"}, {"end", "created_at < ?"}} {
			if ts, err := strconv.ParseInt(c.Query(bound.key), 10, 64); err == nil && ts > 0 {
				query = query.Where(bound.clause, ts)
			}
		}
		rows := []model.ActivityEntry{}
		err := query.Find(&rows).Error
		activityResponse(c, rows, err)
	case "draws":
		rows := []model.ActivityDraw{}
		err := query.Find(&rows).Error
		activityResponse(c, rows, err)
	case "orders":
		rows := []model.ActivityOrder{}
		err := query.Find(&rows).Error
		if admin {
			for i := range rows {
				rows[i].Code = ""
			}
		}
		activityResponse(c, rows, err)
	case "usage":
		rows := []model.ActivityDailyUsage{}
		err := query.Find(&rows).Error
		activityResponse(c, rows, err)
	default:
		common.ApiErrorT(c, "Invalid parameters")
	}
}

func GetActivityProducts(c *gin.Context) {
	rows, err := model.ListActivityProducts(c.GetBool("activity_admin"))
	activityResponse(c, rows, err)
}

func UpdateActivityConfig(c *gin.Context) {
	var config model.ActivityConfig
	if c.ShouldBindJSON(&config) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	config, err := model.SaveActivityConfig(config)
	activityResponse(c, config, err)
}

func SaveActivityProduct(c *gin.Context) {
	var product model.ActivityProduct
	if c.ShouldBindJSON(&product) != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	product, err := model.SaveActivityProduct(product)
	activityResponse(c, product, err)
}

func FindActivityOrder(c *gin.Context) {
	var request struct {
		Code string `json:"code"`
	}
	if c.ShouldBindJSON(&request) != nil {
		common.ApiErrorT(c, "Invalid redemption code format")
		return
	}
	request.Code = strings.TrimSpace(request.Code)
	if _, err := hex.DecodeString(request.Code); err != nil || len(request.Code) != 48 {
		common.ApiErrorT(c, "Invalid redemption code format")
		return
	}
	order, err := model.FindActivityOrder(request.Code)
	activityResponse(c, order, activityRecordError(err, "Redemption code not found"))
}

func CloseActivityOrder(c *gin.Context) {
	var request struct {
		ID     int64  `json:"id"`
		Action string `json:"action"`
	}
	if c.ShouldBindJSON(&request) != nil || request.ID <= 0 || (request.Action != "redeemed" && request.Action != "cancelled") {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	err := model.CloseActivityOrder(request.ID, c.GetInt("id"), request.Action)
	activityResponse(c, nil, activityRecordError(err, "Redemption order not found"))
}

func RefundActivityPayment(c *gin.Context) {
	var request struct {
		TopUpID       int   `json:"top_up_id"`
		RefundedCents int64 `json:"refunded_cents"`
	}
	if c.ShouldBindJSON(&request) != nil || request.TopUpID <= 0 || request.RefundedCents < 0 {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	err := model.RecordActivityPaymentRefund(request.TopUpID, request.RefundedCents, c.GetInt("id"))
	activityResponse(c, nil, activityRecordError(err, "No activity payment record was found for this top-up order"))
}

// Cost totals are bounded to the last 30 days, independent of page pagination.
func ActivitySummary(c *gin.Context) {
	var totals []struct {
		Prize  string `json:"prize"`
		Count  int64  `json:"count"`
		Amount int64  `json:"amount"`
		Quota  int64  `json:"quota"`
	}
	err := model.DB.Model(&model.ActivityDraw{}).Select("prize, COUNT(*) AS count, SUM(amount) AS amount, SUM(quota) AS quota").Where("created_at >= ?", time.Now().Add(-30*24*time.Hour).Unix()).Group("prize").Scan(&totals).Error
	activityResponse(c, totals, err)
}
