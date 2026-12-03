package perfmetrics

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/setting/perf_metrics_setting"
	"github.com/samber/lo"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestClassifyRelayOutcome(t *testing.T) {
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	for _, tc := range []struct {
		name string
		ctx  context.Context
		err  *types.NewAPIError
		want Outcome
	}{
		{"success", context.Background(), nil, OutcomeSuccess},
		{"upstream bad request", context.Background(), types.InitOpenAIError("unknown", 400), OutcomeIgnored},
		{"AI Studio invalid input with generic server type", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "AI Studio request parameters are invalid: Request has no system prompt or conversation content", Type: "server_error"}, 400), OutcomeIgnored},
		{"unprocessable input with generic server code", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "模型服务未接受本次请求，请检查请求内容后重试（常见原因：参数取值不对、上下文过长、消息格式不对、图片无法读取）。", Code: "server_error"}, 422), OutcomeIgnored},
		{"unsupported embeddings response", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "本站不提供向量化(embeddings)接口：所有模型均不支持 embedding，请改用 POST /v1/chat/completions", Type: "server_error"}, 404), OutcomeIgnored},
		{"structured unsupported endpoint", context.Background(), types.InitOpenAIError("unsupported_endpoint", 404), OutcomeIgnored},
		{"generic upstream not found remains failure", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "404 page not found", Type: "server_error"}, 404), OutcomeFailure},
		{"unavailable upstream channel remains failure", context.Background(), types.WithOpenAIError(types.OpenAIError{Message: "No available channel for model gemini-3.1-flash-lite under group Gemini (distributor)", Code: "get_channel_failed"}, 503), OutcomeFailure},
		{"credential error type overrides broad request code", context.Background(), types.WithOpenAIError(types.OpenAIError{Code: "invalid_request", Type: "authentication_error"}, 400), OutcomeFailure},
		{"upstream model missing remains failure", context.Background(), types.InitOpenAIError("model_not_found", 404), OutcomeFailure},
		{"generic local upstream status envelope", context.Background(), types.NewErrorWithStatusCode(errors.New("invalid input"), types.ErrorCodeBadResponseStatusCode, 422), OutcomeIgnored},
		{"local channel configuration failure remains failure", context.Background(), types.NewErrorWithStatusCode(errors.New("invalid channel key"), types.ErrorCodeChannelInvalidKey, 400), OutcomeFailure},
		{"upstream credentials returned as 400", context.Background(), types.InitOpenAIError("invalid_api_key", 400), OutcomeFailure},
		{"wrapped credentials keep their cause", context.Background(), types.NewErrorWithStatusCode(types.InitOpenAIError("invalid_api_key", 400), types.ErrorCodeInvalidRequest, 400), OutcomeFailure},
		{"upstream context limit returned as 500", context.Background(), types.InitOpenAIError("context_length_exceeded", 500), OutcomeIgnored},
		{"local rate limit", context.Background(), types.NewErrorWithStatusCode(errors.New("limited"), types.ErrorCodeInvalidRequest, 429), OutcomeIgnored},
		{"upstream rate limit", context.Background(), types.InitOpenAIError("rate_limit_exceeded", 429), OutcomeFailure},
		{"local quota", context.Background(), types.NewError(errors.New("quota"), types.ErrorCodeInsufficientUserQuota), OutcomeIgnored},
		{"local violation fee", context.Background(), types.NewError(errors.New("csam"), types.ErrorCodeViolationFeeGrokCSAM), OutcomeIgnored},
		{"upstream quota", context.Background(), types.InitOpenAIError("insufficient_quota", 429), OutcomeFailure},
		{"upstream gateway quota", context.Background(), types.InitOpenAIError(types.ErrorCodeInsufficientUserQuota, 403), OutcomeFailure},
		{"unavailable channel", context.Background(), types.NewErrorWithStatusCode(errors.New("disabled"), types.ErrorCodeGetChannelFailed, 403), OutcomeFailure},
		{"empty upstream response", context.Background(), types.NewError(errors.New("empty"), types.ErrorCodeEmptyResponse), OutcomeFailure},
		{"network failure", context.Background(), types.NewOpenAIError(errors.New("connection refused"), types.ErrorCodeDoRequestFailed, 500), OutcomeFailure},
		{"connection closed after non-stream response", canceled, nil, OutcomeSuccess},
		{"client cancellation", canceled, types.NewOpenAIError(errors.New("context canceled"), types.ErrorCodeDoRequestFailed, 500), OutcomeIgnored},
		{"upstream deadline", context.Background(), types.NewOpenAIError(context.DeadlineExceeded, types.ErrorCodeDoRequestFailed, 504), OutcomeFailure},
	} {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, ClassifyRelayOutcome(tc.ctx, &relaycommon.RelayInfo{}, tc.err))
		})
	}
	assert.Equal(t, OutcomeIgnored, ClassifyRelayOutcome(context.Background(), &relaycommon.RelayInfo{PerformanceBusinessRejection: true}, nil))
}

func TestStreamOutcomeClassification(t *testing.T) {
	for _, tc := range []struct {
		name string
		mark func(*relaycommon.StreamStatus)
		end  relaycommon.StreamEndReason
		want Outcome
	}{
		{"completed", (*relaycommon.StreamStatus).MarkCompleted, relaycommon.StreamEndReasonEOF, OutcomeSuccess},
		{"business rejection", func(s *relaycommon.StreamStatus) { s.MarkFailed("context_length_exceeded", "", 0) }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"service error", func(s *relaycommon.StreamStatus) { s.MarkFailed("server_error", "", 0) }, relaycommon.StreamEndReasonEOF, OutcomeFailure},
		{"stream invalid input with generic server type", func(s *relaycommon.StreamStatus) { s.MarkFailed("", "server_error", 422) }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"error after completion", func(s *relaycommon.StreamStatus) { s.MarkCompleted(); s.MarkFailed("", "server_error", 0) }, relaycommon.StreamEndReasonEOF, OutcomeFailure},
		{"output limit", func(s *relaycommon.StreamStatus) { s.MarkIncomplete("max_output_tokens") }, relaycommon.StreamEndReasonEOF, OutcomeSuccess},
		{"content filter", func(s *relaycommon.StreamStatus) { s.MarkIncomplete("content_filter") }, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"client cancel", (*relaycommon.StreamStatus).MarkCancelled, relaycommon.StreamEndReasonEOF, OutcomeIgnored},
		{"client gone", nil, relaycommon.StreamEndReasonClientGone, OutcomeIgnored},
		{"timeout", nil, relaycommon.StreamEndReasonTimeout, OutcomeFailure},
		{"missing terminal", nil, relaycommon.StreamEndReasonEOF, OutcomeFailure},
		{"done marker without terminal", nil, relaycommon.StreamEndReasonDone, OutcomeSuccess},
	} {
		t.Run(tc.name, func(t *testing.T) {
			stream := relaycommon.NewStreamStatus()
			stream.RequireTerminal()
			if tc.mark != nil {
				tc.mark(stream)
			}
			stream.SetEndReason(tc.end, nil)
			assert.Equal(t, tc.want, ClassifyRelayOutcome(context.Background(), &relaycommon.RelayInfo{StreamStatus: stream}, nil))
		})
	}
}

func TestRequestRejectionsDoNotChangeAvailabilityDenominator(t *testing.T) {
	require.True(t, perf_metrics_setting.GetSetting().Enabled)
	require.Nil(t, common.RDB)
	hotBuckets.Clear()
	t.Cleanup(func() { hotBuckets.Clear() })
	info := &relaycommon.RelayInfo{OriginModelName: "test-model", UsingGroup: "test-group", StartTime: time.Now()}
	RecordRelayResult(context.Background(), info, nil)
	for _, apiErr := range []*types.NewAPIError{
		types.InitOpenAIError("server_error", 400),
		types.InitOpenAIError("server_error", 422),
		types.WithOpenAIError(types.OpenAIError{Message: "本站不提供向量化(embeddings)接口：所有模型均不支持 embedding，请改用 POST /v1/chat/completions"}, 404),
	} {
		RecordRelayResult(context.Background(), info, apiErr)
	}
	stats := mergedHotBuckets()[bucketKey{model: "test-model", group: "test-group"}]
	assert.EqualValues(t, 1, stats.requestCount, "rejected input must not increase the denominator")
	assert.EqualValues(t, 1, stats.successCount, "rejected input must not become a success")
	RecordRelayResult(context.Background(), info, types.InitOpenAIError("get_channel_failed", 503))
	stats = mergedHotBuckets()[bucketKey{model: "test-model", group: "test-group"}]
	assert.EqualValues(t, 2, stats.requestCount)
	assert.EqualValues(t, 1, stats.successCount, "an upstream outage must still lower availability")
}

func TestClientCancellationDuringUpstreamRead(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	stream := relaycommon.NewStreamStatus()
	stream.RequireTerminal()
	stream.SetEndReason(relaycommon.StreamEndReasonScannerErr, errors.New("reader closed"))
	assert.Equal(t, OutcomeIgnored, ClassifyRelayOutcome(ctx, &relaycommon.RelayInfo{StreamStatus: stream}, nil))

	deadline := relaycommon.NewStreamStatus()
	deadline.SetEndReason(relaycommon.StreamEndReasonClientGone, context.DeadlineExceeded)
	assert.Equal(t, OutcomeFailure, ClassifyRelayOutcome(context.Background(), &relaycommon.RelayInfo{StreamStatus: deadline}, nil))
}

func TestPerformanceWindowIncludesCurrentHour(t *testing.T) {
	now := time.Date(2026, 9, 14, 12, 37, 0, 0, time.UTC)
	start, end := queryWindow(now, 24)
	assert.Equal(t, time.Date(2026, 9, 13, 13, 0, 0, 0, time.UTC).Unix(), start)
	assert.Equal(t, now.Unix(), end)
}

func TestHourlySuccessSeriesWeightsSmallerBuckets(t *testing.T) {
	points := recentSuccessSeries(map[int64]counters{
		3600: {requestCount: 100, successCount: 100},
		3900: {requestCount: 1},
		7200: {requestCount: 1, successCount: 1},
	})
	assert.Equal(t, []SuccessRatePoint{{Ts: 3600, SuccessRate: 99.01}, {Ts: 7200, SuccessRate: 100}}, points)
}

func TestRecentHistoryRejectsOversizedModelLists(t *testing.T) {
	_, err := QuerySummaryAll(24, nil, make([]string, 51)...)
	require.EqualError(t, err, "Invalid parameters")
}

// Terminal task sampling: success/failure counts, end-to-end latency, and
// token throughput only for successful tasks that report tokens.
func TestRecordTaskResultSamplesTerminalTasks(t *testing.T) {
	hotBuckets.Clear()
	t.Cleanup(func() { hotBuckets.Clear() })
	now := time.Now().Unix()
	RecordTaskResult(&model.Task{
		Status:     model.TaskStatusSuccess,
		Group:      "a",
		SubmitTime: now - 120,
		StartTime:  now - 100,
		FinishTime: now,
		Properties: model.Properties{OriginModelName: "video-model"},
	}, &relaycommon.TaskInfo{TotalTokens: 5000})
	RecordTaskResult(&model.Task{
		Status:     model.TaskStatusFailure,
		Group:      "a",
		SubmitTime: now - 60,
		FinishTime: now,
		Properties: model.Properties{OriginModelName: "video-model"},
	}, relaycommon.FailTaskInfo("boom"))
	RecordTaskResult(&model.Task{Status: model.TaskStatusSuccess, FinishTime: now}, nil)

	assert.Equal(t, map[bucketKey]counters{
		{model: "video-model", group: "a"}: {
			requestCount:   2,
			successCount:   1,
			totalLatencyMs: 180000,
			outputTokens:   5000,
			generationMs:   100000,
		},
	}, mergedHotBuckets())
}

// Immediate submit results: only successes are sampled, timed from relay start.
func TestRecordImmediateTaskResultSamplesSuccessOnly(t *testing.T) {
	hotBuckets.Clear()
	t.Cleanup(func() { hotBuckets.Clear() })
	info := &relaycommon.RelayInfo{OriginModelName: "image-model", UsingGroup: "a", StartTime: time.Now().Add(-2 * time.Second)}
	RecordImmediateTaskResult(info, &relaycommon.TaskInfo{Status: model.TaskStatusSuccess, TotalTokens: 4096})
	RecordImmediateTaskResult(info, relaycommon.FailTaskInfo("boom"))
	RecordImmediateTaskResult(info, &relaycommon.TaskInfo{Status: model.TaskStatusInProgress})
	RecordImmediateTaskResult(info, nil)

	merged := mergedHotBuckets()
	require.Len(t, merged, 1)
	got := merged[bucketKey{model: "image-model", group: "a"}]
	assert.GreaterOrEqual(t, got.totalLatencyMs, int64(2000))
	assert.Equal(t, counters{
		requestCount:   1,
		successCount:   1,
		totalLatencyMs: got.totalLatencyMs,
		outputTokens:   4096,
		generationMs:   got.totalLatencyMs,
	}, got)
}

func mergedHotBuckets() map[bucketKey]counters {
	merged := map[bucketKey]counters{}
	hotBuckets.Range(func(key, value any) bool {
		k := key.(bucketKey)
		k.bucketTs = 0
		mergeCounters(merged, k, value.(*atomicBucket).snapshot())
		return true
	})
	return merged
}

// TEST_PERF_MYSQL_DSN / TEST_PERF_POSTGRES_DSN optionally run the aggregation
// against isolated real MySQL/PostgreSQL databases.
func TestPerformanceAggregationAndFlush(t *testing.T) {
	for _, dialect := range []struct{ name, env string }{
		{"sqlite", ""}, {"mysql", "TEST_PERF_MYSQL_DSN"}, {"postgres", "TEST_PERF_POSTGRES_DSN"},
	} {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := ""
			if dialect.env != "" {
				dsn = os.Getenv(dialect.env)
				if dsn == "" {
					t.Skip("isolated test database DSN is not configured")
				}
			}
			t.Setenv("SQL_DSN", dsn)
			oldDB, oldPath, oldMaster, oldRedis := model.DB, common.SQLitePath, common.IsMasterNode, common.RedisEnabled
			oldType, oldLogType := common.MainDatabaseType(), common.LogDatabaseType()
			common.SQLitePath, common.IsMasterNode, common.RedisEnabled = filepath.Join(t.TempDir(), "perf.db"), false, false
			hotBuckets.Clear()
			t.Cleanup(func() {
				model.DB, common.SQLitePath, common.IsMasterNode, common.RedisEnabled = oldDB, oldPath, oldMaster, oldRedis
				common.SetDatabaseTypes(oldType, oldLogType)
				hotBuckets.Clear()
			})
			require.NoError(t, model.InitDB())
			db := model.DB
			sqlDB, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { require.NoError(t, sqlDB.Close()) })
			require.NoError(t, db.Migrator().DropTable(&model.PerfMetric{}))
			require.NoError(t, db.AutoMigrate(&model.PerfMetric{}))
			versionQuery := "SELECT version()"
			if dialect.name == "sqlite" {
				versionQuery = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
			t.Logf("database version: %s", version)

			now := time.Now()
			start, _ := queryWindow(now, 24)
			hour := now.Unix() - now.Unix()%3600 - 3600
			t.Run("restart across an hour boundary", func(t *testing.T) {
				// Older history is already persistent. The last completed hour
				// and the current hour still have samples in the outgoing process.
				const name = "restart-model"
				groups := []string{"restart-a", "restart-b"}
				for _, group := range groups {
					require.NoError(t, model.UpsertPerfMetric(&model.PerfMetric{
						ModelName: name, Group: group, BucketTs: hour - 3600, RequestCount: 4, SuccessCount: 3,
					}))
					for _, ts := range []int64{hour, hour + 3600} {
						bucket := &atomicBucket{}
						bucket.add(Sample{Success: true})
						hotBuckets.Store(bucketKey{model: name, group: group, bucketTs: ts}, bucket)
					}
				}
				Flush()                                       // shutdown starts while a request is still running
				Record(Sample{Model: name, Group: groups[0]}) // completes while the server drains
				Flush()                                       // final shutdown flush must add only the later request
				hotBuckets.Clear()
				report, err := QueryAvailability(groups)
				require.NoError(t, err)
				require.Len(t, report.Groups, 2)
				require.Len(t, report.Models, 1)
				require.Len(t, report.Models[0].Groups, 2)
				for i, group := range report.Groups {
					require.Len(t, group.Models, 1)
					expected := []int64{4, 1, 1}
					if i == 0 {
						expected[2]++
					}
					for _, row := range []AvailabilityStats{group.AvailabilityStats, group.Models[0].AvailabilityStats, report.Models[0].Groups[i].AvailabilityStats} {
						assert.Equal(t, expected, row.HourlyRequests[AvailabilityHours-3:])
						assert.Equal(t, []int64{3, 1, 1}, row.HourlySuccesses[AvailabilityHours-3:])
					}
				}
				assert.Equal(t, []int64{8, 2, 3}, report.Models[0].HourlyRequests[AvailabilityHours-3:])
				require.NoError(t, db.Where("model_name = ?", name).Delete(&model.PerfMetric{}).Error)
			})
			// Historical counters remain usable without reclassification or migration.
			for _, row := range []model.PerfMetric{
				{ModelName: "test-model", Group: "a", BucketTs: hour, RequestCount: 100, SuccessCount: 100, TotalLatencyMs: 100000, TtftCount: 100, TtftSumMs: 10000, OutputTokens: 200, GenerationMs: 40000},
				{ModelName: "test-model", Group: "inactive", BucketTs: hour, RequestCount: 100},
				{ModelName: "test-model", Group: "a", BucketTs: start - 3600, RequestCount: 100},
			} {
				require.NoError(t, model.UpsertPerfMetric(&row))
			}
			groups := []string{"a", "b"}

			RecordRelayResult(context.Background(), &relaycommon.RelayInfo{OriginModelName: "test-model", UsingGroup: "b", StartTime: now}, types.InitOpenAIError("unknown", 400))
			businessRejected, err := QuerySummaryAll(24, groups)
			require.NoError(t, err)
			require.NotNil(t, businessRejected.Summary)
			assert.Equal(t, 100.0, businessRejected.Summary.SuccessRate)

			failure := &atomicBucket{}
			failure.add(Sample{LatencyMs: 2000})
			hotBuckets.Store(bucketKey{model: "test-model", group: "b", bucketTs: hour}, failure)
			// Availability follows the supplied group order and fills the previous hour's cell.
			availability, err := QueryAvailability([]string{"b", "a"})
			require.NoError(t, err)
			hourly := func(requests, successes int64) AvailabilityStats {
				stats := AvailabilityStats{HourlyRequests: make([]int64, AvailabilityHours), HourlySuccesses: make([]int64, AvailabilityHours)}
				stats.HourlyRequests[AvailabilityHours-2], stats.HourlySuccesses[AvailabilityHours-2] = requests, successes
				stats.RequestCount = requests
				return stats
			}
			statsA, statsB, statsAll := hourly(100, 100), hourly(1, 0), hourly(101, 100)
			statsA.SuccessRate, statsA.AvgLatencyMs, statsA.AvgTps = 100, 1000, 5
			statsB.AvgLatencyMs = 2000
			statsAll.SuccessRate, statsAll.AvgLatencyMs, statsAll.AvgTps = 99.01, 1009, 5
			assert.Equal(t, AvailabilityResult{
				WindowStart: start, WindowEnd: availability.WindowEnd, Summary: statsAll,
				Groups: []AvailabilityGroup{
					{Group: "b", AvailabilityStats: statsB, Models: []AvailabilityModel{{ModelName: "test-model", AvailabilityStats: statsB}}},
					{Group: "a", AvailabilityStats: statsA, Models: []AvailabilityModel{{ModelName: "test-model", AvailabilityStats: statsA}}},
				},
				Models: []AvailabilityModel{{
					ModelName: "test-model", AvailabilityStats: statsAll,
					Groups: []AvailabilityGroup{{Group: "b", AvailabilityStats: statsB}, {Group: "a", AvailabilityStats: statsA}},
				}},
			}, availability)
			// A cached report is reused until it expires, even when new samples arrive.
			clear(availabilityCache.entries)
			t.Cleanup(func() { clear(availabilityCache.entries) })
			cachedBefore, err := QueryAvailabilityCached([]string{"cache-only"})
			require.NoError(t, err)
			cacheSample := &atomicBucket{}
			cacheSample.add(Sample{Success: true})
			hotBuckets.Store(bucketKey{model: "cache-model", group: "cache-only", bucketTs: hour}, cacheSample)
			cachedAfter, err := QueryAvailabilityCached([]string{"cache-only"})
			require.NoError(t, err)
			assert.Equal(t, cachedBefore, cachedAfter)
			assert.Zero(t, cachedAfter.Summary.RequestCount)
			uncached, err := QueryAvailability([]string{"cache-only"})
			require.NoError(t, err)
			assert.Equal(t, int64(1), uncached.Summary.RequestCount)
			// Group-list cache keys must not collide when names contain a delimiter.
			clear(availabilityCache.entries)
			combinedGroup, err := QueryAvailabilityCached([]string{"a,b"})
			require.NoError(t, err)
			assert.Zero(t, combinedGroup.Summary.RequestCount)
			separateGroups, err := QueryAvailabilityCached([]string{"a", "b"})
			require.NoError(t, err)
			assert.Equal(t, int64(101), separateGroups.Summary.RequestCount)
			before, err := Query(QueryParams{Model: "test-model", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			require.NotNil(t, before.Summary)
			assert.Equal(t, Summary{SuccessRate: 99.01, AvgLatencyMs: 1009, AvgTps: 5}, *before.Summary)
			assert.Equal(t, start, before.WindowStart)
			require.Len(t, before.Series, 1)
			assert.Equal(t, hour, before.Series[0].Ts)
			assert.InDelta(t, 99.01, before.Series[0].SuccessRate, 0.01)
			require.Len(t, before.Groups, 2)

			summary, err := QuerySummaryAll(24, groups)
			require.NoError(t, err)
			assert.Equal(t, before.Summary, summary.Summary)
			require.Len(t, summary.Models, 1)
			assert.Equal(t, 99.01, summary.Models[0].SuccessRate)
			assert.Equal(t, 99.01, summary.Models[0].RecentSuccessSeries[0].SuccessRate)
			encoded, err := common.Marshal(summary)
			require.NoError(t, err)
			assert.NotContains(t, string(encoded), "request_count")
			assert.NotContains(t, string(encoded), "success_count")

			Flush()
			Flush()
			after, err := Query(QueryParams{Model: "test-model", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Equal(t, before.Summary, after.Summary)
			assert.Equal(t, before.Series, after.Series)

			// The running hour is written as well, so a restart loses at most one
			// flush interval and other nodes see it; it is still counted once.
			current := bucketStart(time.Now().Unix())
			running := &atomicBucket{}
			running.add(Sample{Success: true, LatencyMs: 100})
			hotBuckets.Store(bucketKey{model: "running-model", group: "a", bucketTs: current}, running)
			Flush()
			runningRows, err := model.GetPerfMetrics("running-model", "a", current, current)
			require.NoError(t, err)
			require.Len(t, runningRows, 1)
			assert.Equal(t, int64(1), runningRows[0].RequestCount)
			withRunning, err := QueryAvailability(groups)
			require.NoError(t, err)
			runningModel, found := lo.Find(withRunning.Models, func(m AvailabilityModel) bool { return m.ModelName == "running-model" })
			require.True(t, found)
			assert.Equal(t, int64(1), runningModel.RequestCount)
			// Leave the later totals in this test unaffected.
			hotBuckets.Delete(bucketKey{model: "running-model", group: "a", bucketTs: current})
			require.NoError(t, db.Where("model_name = ?", "running-model").Delete(&model.PerfMetric{}).Error)

			RecordRelayResult(context.Background(), &relaycommon.RelayInfo{OriginModelName: "test-model", UsingGroup: "a", StartTime: now}, types.InitOpenAIError("context_length_exceeded", 400))
			after, err = Query(QueryParams{Model: "test-model", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Equal(t, before.Summary, after.Summary)
			onlyA, err := Query(QueryParams{Model: "test-model", Group: "a", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Equal(t, 100.0, onlyA.Summary.SuccessRate)
			empty, err := Query(QueryParams{Model: "missing", Hours: 24, AllowedGroups: groups})
			require.NoError(t, err)
			assert.Nil(t, empty.Summary)
			assert.Empty(t, empty.Series)

			require.NoError(t, model.UpsertPerfMetric(&model.PerfMetric{ModelName: "second-model", Group: "a", BucketTs: hour, RequestCount: 1}))
			combined, err := QuerySummaryAll(24, groups)
			require.NoError(t, err)
			assert.Equal(t, 98.04, combined.Summary.SuccessRate)
			assert.Equal(t, 99.01, combined.Models[0].SuccessRate)

			t.Run("recent models are summarized over their status sample hours", func(t *testing.T) {
				for i := range 26 {
					require.NoError(t, model.UpsertPerfMetric(&model.PerfMetric{
						ModelName: "history-model", Group: "a", BucketTs: hour - int64(i+1)*6*3600,
						RequestCount: 1, SuccessCount: 1,
					}))
				}
				for _, row := range []model.PerfMetric{
					{ModelName: "history-model", Group: "a", BucketTs: hour + 60, RequestCount: 100, SuccessCount: 100},
					{ModelName: "history-model", Group: "inactive", BucketTs: hour + 120, RequestCount: 100},
					{ModelName: "history-model", Group: "a", BucketTs: hour + 2*3600, RequestCount: 1},
					{ModelName: "history-idle", Group: "a", BucketTs: hour - 3*24*3600, RequestCount: 1},
					{ModelName: "history-hidden", Group: "inactive", BucketTs: hour - 3*24*3600, RequestCount: 1},
				} {
					require.NoError(t, model.UpsertPerfMetric(&row))
				}
				require.NoError(t, db.Create(&model.PerfMetric{ModelName: "history-model", Group: "a", BucketTs: hour - 3600}).Error)
				hotFailure := &atomicBucket{}
				hotFailure.add(Sample{})
				hotBuckets.Store(bucketKey{model: "history-model", group: "b", bucketTs: hour + 120}, hotFailure)
				hotSuccess := &atomicBucket{}
				hotSuccess.add(Sample{Success: true})
				hotBuckets.Store(bucketKey{model: "history-hot", group: "a", bucketTs: hour}, hotSuccess)
				hiddenFailure := &atomicBucket{}
				hiddenFailure.add(Sample{})
				hotBuckets.Store(bucketKey{model: "history-hidden", group: "inactive", bucketTs: hour}, hiddenFailure)

				window, err := QuerySummaryAll(24, groups)
				require.NoError(t, err)
				history, err := QuerySummaryAll(24, groups, "history-model", "history-idle", "history-hidden", "history-hot", "missing")
				require.NoError(t, err)
				assert.Equal(t, window.WindowStart, history.WindowStart)
				summaries := lo.KeyBy(history.Models, func(m ModelSummary) string { return m.ModelName })
				assert.Equal(t, int64(124), summaries["history-model"].RequestCount)
				assert.Equal(t, 99.19, summaries["history-model"].SuccessRate)
				assert.Equal(t, int64(1), summaries["history-idle"].RequestCount)
				assert.Equal(t, 0.0, summaries["history-idle"].SuccessRate)
				assert.NotContains(t, summaries, "history-hidden")
				points := history.RecentSuccessSeries["history-model"]
				require.Len(t, points, 24)
				expected := make([]SuccessRatePoint, 0, 24)
				for i := 23; i > 0; i-- {
					expected = append(expected, SuccessRatePoint{Ts: hour - int64(i)*6*3600, SuccessRate: 100})
				}
				expected = append(expected, SuccessRatePoint{Ts: hour, SuccessRate: 99.01})
				assert.Equal(t, expected, points)
				assert.Equal(t, []SuccessRatePoint{{Ts: hour - 3*24*3600, SuccessRate: 0}}, history.RecentSuccessSeries["history-idle"])
				assert.Equal(t, []SuccessRatePoint{{Ts: hour, SuccessRate: 100}}, history.RecentSuccessSeries["history-hot"])
				assert.Empty(t, history.RecentSuccessSeries["history-hidden"])
				assert.Empty(t, history.RecentSuccessSeries["missing"])

				denied, err := QuerySummaryAll(24, []string{}, "history-model", "history-hidden")
				require.NoError(t, err)
				assert.Empty(t, denied.RecentSuccessSeries)
				Flush()
				persisted, err := QuerySummaryAll(24, groups, "history-model", "history-hot")
				require.NoError(t, err)
				assert.Equal(t, points, persisted.RecentSuccessSeries["history-model"])
				assert.Equal(t, history.RecentSuccessSeries["history-hot"], persisted.RecentSuccessSeries["history-hot"])
			})

			t.Run("recent history stops at the 7 day boundary even with fewer than 24 samples", func(t *testing.T) {
				historyStart, _ := queryWindow(now, 7*24)
				for _, row := range []model.PerfMetric{
					{ModelName: "history-boundary", Group: "a", BucketTs: historyStart, RequestCount: 1, SuccessCount: 1},
					{ModelName: "history-boundary", Group: "a", BucketTs: historyStart - 3600, RequestCount: 1},
					{ModelName: "history-expired", Group: "a", BucketTs: historyStart - 3600, RequestCount: 1},
				} {
					require.NoError(t, model.UpsertPerfMetric(&row))
				}
				hotExpired := &atomicBucket{}
				hotExpired.add(Sample{Success: true})
				hotBuckets.Store(bucketKey{model: "history-hot-expired", group: "a", bucketTs: historyStart - 3600}, hotExpired)
				hotBoundary := &atomicBucket{}
				hotBoundary.add(Sample{Success: true})
				hotBuckets.Store(bucketKey{model: "history-hot-boundary", group: "a", bucketTs: historyStart}, hotBoundary)

				history, err := QuerySummaryAll(24, groups, "history-boundary", "history-expired", "history-hot-expired", "history-hot-boundary")
				require.NoError(t, err)
				assert.Equal(t, []SuccessRatePoint{{Ts: historyStart, SuccessRate: 100}}, history.RecentSuccessSeries["history-boundary"])
				assert.Equal(t, []SuccessRatePoint{{Ts: historyStart, SuccessRate: 100}}, history.RecentSuccessSeries["history-hot-boundary"])
				assert.Empty(t, history.RecentSuccessSeries["history-expired"])
				assert.Empty(t, history.RecentSuccessSeries["history-hot-expired"])
			})
		})
	}
}
