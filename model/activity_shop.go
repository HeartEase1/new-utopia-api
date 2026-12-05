package model

import (
	"errors"
	"net/url"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type ActivityProduct struct {
	ID           int64  `json:"id" gorm:"primaryKey"`
	Name         string `json:"name" gorm:"size:200"`
	Image        string `json:"image" gorm:"type:text"`
	Description  string `json:"description" gorm:"type:text"`
	Contact      string `json:"contact" gorm:"type:text"`
	Price        int64  `json:"price"`
	Stock        int    `json:"stock"`
	LimitPerUser int    `json:"limit_per_user"`
	ValidDays    int    `json:"valid_days"`
	Active       bool   `json:"active"`
	Priority     int    `json:"priority" gorm:"not null;default:0"`
	Version      int64  `json:"version"`
}

type ActivityOrder struct {
	ID          int64  `json:"id" gorm:"primaryKey"`
	UserID      int    `json:"user_id" gorm:"uniqueIndex:idx_activity_order_request,priority:1;index:idx_activity_order_user_product,priority:1"`
	RequestKey  string `json:"request_key" gorm:"size:64;uniqueIndex:idx_activity_order_request,priority:2"`
	ProductID   int64  `json:"product_id" gorm:"index:idx_activity_order_user_product,priority:2"`
	Name        string `json:"name" gorm:"size:200"`
	Description string `json:"description" gorm:"type:text"`
	Contact     string `json:"contact" gorm:"type:text"`
	Price       int64  `json:"price"`
	Code        string `json:"code,omitempty" gorm:"size:48"`
	CodeHash    string `json:"-" gorm:"size:64;uniqueIndex"`
	Status      string `json:"status" gorm:"size:16;index:idx_activity_order_expiry,priority:1"`
	CreatedAt   int64  `json:"created_at"`
	ExpiresAt   int64  `json:"expires_at" gorm:"index:idx_activity_order_expiry,priority:2"`
	ClosedAt    int64  `json:"closed_at"`
	OperatorID  int    `json:"operator_id"`
}

func SaveActivityProduct(product ActivityProduct) (ActivityProduct, error) {
	if product.Priority < 0 || product.Priority > 1000000 {
		return product, common.NewMessage("Invalid product settings")
	}
	if product.Name == "" || len(product.Name) > 200 || len(product.Description) > 10000 || len(product.Contact) > 2000 || len(product.Image) > 2048 || product.Price < 1 || product.Price > common.MaxWalletQuota || product.Stock < 0 || product.Stock > 1000000 || product.LimitPerUser < 1 || product.LimitPerUser > 1000000 || product.ValidDays < 1 || product.ValidDays > 3650 {
		return product, common.NewMessage("Invalid product settings")
	}
	if product.Image != "" {
		u, err := url.Parse(product.Image)
		if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
			return product, common.NewMessage("Invalid product image URL")
		}
	}
	if product.ID == 0 {
		product.Version = 1
		err := DB.Create(&product).Error
		return product, err
	}
	version := product.Version
	product.Version++
	result := DB.Model(&ActivityProduct{}).Where("id = ? AND version = ?", product.ID, version).Select("name", "image", "description", "contact", "price", "stock", "limit_per_user", "valid_days", "active", "priority", "version").Updates(&product)
	if result.Error != nil {
		return product, result.Error
	}
	if result.RowsAffected != 1 {
		return product, common.NewMessage("Product changed; reload before saving")
	}
	return product, nil
}

func ListActivityProducts(admin bool) ([]ActivityProduct, error) {
	query := DB.Order("priority DESC").Order("id DESC").Limit(200)
	if !admin {
		query = query.Where("active = ?", true)
	}
	rows := []ActivityProduct{}
	err := query.Find(&rows).Error
	return rows, err
}

func RedeemActivityProduct(userID int, productID int64, expectedPrice int64, key string) (*ActivityOrder, error) {
	if len(key) < 16 || len(key) > 64 {
		return nil, common.NewMessage("Invalid request key")
	}
	var order ActivityOrder
	err := DB.Where("user_id = ? AND request_key = ?", userID, key).First(&order).Error
	if err == nil {
		return &order, nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, err
	}
	config, err := GetActivityConfig()
	if err != nil {
		return nil, err
	}
	if !config.Enabled || !config.ShopEnabled {
		return nil, common.NewMessage("Activity is paused")
	}
	if err = CheckActivityEligibility(userID); err != nil {
		return nil, err
	}
	err = DB.Transaction(func(tx *gorm.DB) error {
		account, err := activityAccount(tx, userID)
		if err != nil {
			return err
		}
		err = tx.Where("user_id = ? AND request_key = ?", userID, key).First(&order).Error
		if err == nil {
			return nil
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		now := time.Now()
		eligible, err := activityEligibility(tx, account, now)
		if err != nil {
			return err
		}
		if !eligible {
			return common.NewMessage("Recharge at least CNY 10 in the last 7 days to participate")
		}
		var product ActivityProduct
		if err = lockForUpdate(tx).First(&product, productID).Error; err != nil {
			return err
		}
		if product.Price != expectedPrice {
			return common.NewMessage("Product price changed; refresh and confirm again")
		}
		if !product.Active || product.Stock < 1 {
			return common.NewMessage("Product is unavailable")
		}
		if account.Coins < product.Price {
			return common.NewMessage("Insufficient shop coins")
		}
		var count int64
		if err = tx.Model(&ActivityOrder{}).Where("user_id = ? AND product_id = ? AND status IN ?", userID, productID, []string{"pending", "redeemed"}).Count(&count).Error; err != nil {
			return err
		}
		if count >= int64(product.LimitPerUser) {
			return common.NewMessage("Product purchase limit reached")
		}
		code, err := activityCode()
		if err != nil {
			return err
		}
		contact := product.Contact
		if contact == "" {
			contact = config.Contact
		}
		order = ActivityOrder{UserID: userID, ProductID: productID, RequestKey: key, Name: product.Name, Description: product.Description, Contact: contact, Price: product.Price, Code: code, CodeHash: activityCodeHash(code), Status: "pending", CreatedAt: now.Unix(), ExpiresAt: now.Add(time.Duration(product.ValidDays) * 24 * time.Hour).Unix()}
		if err = tx.Session(&gorm.Session{Logger: tx.Logger.LogMode(logger.Silent)}).Create(&order).Error; err != nil {
			return err
		}
		if err = tx.Model(&product).Updates(map[string]any{"stock": product.Stock - 1, "version": product.Version + 1}).Error; err != nil {
			return err
		}
		return activityChange(tx, account, "coins", -product.Price, "redemption", key)
	})
	return &order, err
}

func CloseActivityOrder(orderID int64, operatorID int, action string) error {
	if action != "redeemed" && action != "cancelled" && action != "expired" {
		return common.NewMessage("Invalid parameters")
	}
	var initial ActivityOrder
	if err := DB.First(&initial, orderID).Error; err != nil {
		return err
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		account, err := activityAccount(tx, initial.UserID)
		if err != nil {
			return err
		}
		var order ActivityOrder
		if err = lockForUpdate(tx).First(&order, orderID).Error; err != nil {
			return err
		}
		if order.Status == action {
			return nil
		}
		if order.Status != "pending" {
			if action == "expired" {
				return nil
			}
			return common.NewMessage("Order is already closed")
		}
		now := time.Now().Unix()
		if action == "redeemed" && order.ExpiresAt <= now {
			return common.NewMessage("Redemption code expired")
		}
		if action == "expired" && order.ExpiresAt > now {
			return common.NewMessage("Order has not expired")
		}
		order.Status, order.ClosedAt, order.OperatorID = action, now, operatorID
		if err = tx.Omit("code").Save(&order).Error; err != nil {
			return err
		}
		if action == "redeemed" {
			return nil
		}
		if err = tx.Model(&ActivityProduct{}).Where("id = ?", order.ProductID).Updates(map[string]any{"stock": gorm.Expr("stock + 1"), "version": gorm.Expr("version + 1")}).Error; err != nil {
			return err
		}
		return activityChange(tx, account, "coins", order.Price, "redemption_refund", order.RequestKey)
	})
}

func FindActivityOrder(code string) (*ActivityOrder, error) {
	var order ActivityOrder
	err := DB.Where("code_hash = ?", activityCodeHash(code)).First(&order).Error
	order.Code = ""
	return &order, err
}
