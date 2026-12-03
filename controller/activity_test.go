package controller

import (
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func TestActivityRecordErrors(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, message := range []string{"Redemption code not found", "Redemption order not found", "No activity payment record was found for this top-up order", "Product is unavailable"} {
		t.Run(message, func(t *testing.T) {
			response := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(response)
			activityResponse(ctx, nil, activityRecordError(fmt.Errorf("lookup: %w", gorm.ErrRecordNotFound), message))
			var body struct {
				Success    bool   `json:"success"`
				MessageKey string `json:"message_key"`
				Uncertain  bool   `json:"uncertain"`
			}
			require.NoError(t, common.Unmarshal(response.Body.Bytes(), &body))
			assert.False(t, body.Success)
			assert.Equal(t, message, body.MessageKey)
			assert.False(t, body.Uncertain)
		})
	}
	response := httptest.NewRecorder()
	ctx, _ := gin.CreateTestContext(response)
	activityResponse(ctx, nil, activityRecordError(errors.New("internal database detail"), "Redemption code not found"))
	assert.Contains(t, response.Body.String(), `"uncertain":true`)
	assert.NotContains(t, response.Body.String(), "internal database detail")
	assert.Contains(t, response.Body.String(), "Activity request failed; please retry")
	assert.NoError(t, activityRecordError(nil, "Redemption code not found"))
}

func TestFindActivityOrderRejectsMalformedCode(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, code := range []string{"", "short", strings.Repeat("z", 48), strings.Repeat("a", 50)} {
		response := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(response)
		body, err := common.Marshal(map[string]string{"code": code})
		require.NoError(t, err)
		ctx.Request = httptest.NewRequest("POST", "/api/activity/admin/orders/find", strings.NewReader(string(body)))
		ctx.Request.Header.Set("Content-Type", "application/json")
		FindActivityOrder(ctx)
		assert.Contains(t, response.Body.String(), "Invalid redemption code format")
		assert.NotContains(t, response.Body.String(), "uncertain")
	}
}
