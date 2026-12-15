package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestGameplayErrorCorrelatesWorkerRejectionWithoutPrivateData(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var audit bytes.Buffer
	writer := log.Writer()
	log.SetOutput(&audit)
	defer log.SetOutput(writer)

	workerID := make(chan string, 1)
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		workerID <- r.Header.Get("X-Request-ID")
		w.WriteHeader(http.StatusUnprocessableEntity)
		w.Write([]byte(`{"error":"invalid_combat_command","rejectionCode":"ActorDead","message":"private-worker-entropy"}`))
	}))
	defer worker.Close()
	client := roguelikeWorkerClient{URL: worker.URL, Token: strings.Repeat("x", 32)}
	router := gin.New()
	router.Use(RequestIDMiddleware(), MutationAuditMiddleware())
	router.POST("/runs/:id", func(c *gin.Context) {
		_, err := client.call(c.Request.Context(), "/transition", JSONMap{"seed": "private-seed"})
		failure := publicRoguelikeWorkerFailure(err)
		if failure == nil {
			t.Fatalf("missing public worker rejection: %v", err)
		}
		writeRoguelikeError(c, roguelikeError(http.StatusConflict, failure.Code, failure.Message))
	})
	for _, id := range []string{"browser-12_4.x", "тест", strings.Repeat("a", 129)} {
		audit.Reset()
		req := httptest.NewRequest(http.MethodPost, "/runs/private-run?token=private-token", strings.NewReader("private-body"))
		req.Header.Set("X-Request-ID", id)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		got := res.Header().Get("X-Request-ID")
		if !validRequestID(got) || (got == id) != (id == "browser-12_4.x") {
			t.Fatalf("unexpected request id %q", got)
		}
		var body map[string]string
		if res.Code != http.StatusConflict || json.Unmarshal(res.Body.Bytes(), &body) != nil ||
			body["code"] != "combat_actor_dead" || body["error"] == "" || body["request_id"] != got {
			t.Fatalf("missing rejection or request id: %d %s", res.Code, res.Body)
		}
		if len(workerID) != 1 || <-workerID != got || !strings.Contains(audit.String(), `request_id="`+got+`"`) ||
			!strings.Contains(audit.String(), `path="/runs/:id"`) || !strings.Contains(audit.String(), `error_code="combat_actor_dead"`) {
			t.Fatalf("lost worker or audit correlation: %s", audit.String())
		}
		if strings.Contains(audit.String()+res.Body.String(), "private-") || strings.Contains(audit.String(), body["error"]) {
			t.Fatalf("unsafe diagnostic: %s %s", audit.String(), res.Body)
		}
	}
}

func TestGameplayErrorKeepsInternalFailuresOpaqueAndRuntimeRevisionIntact(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var audit bytes.Buffer
	writer := log.Writer()
	log.SetOutput(&audit)
	defer log.SetOutput(writer)

	internal := errors.New("private-database-detail")
	expected, actual := int64(4), int64(5)
	for _, tc := range []struct {
		code    string
		status  int
		handler gin.HandlerFunc
	}{
		{"run_state_error", 500, func(c *gin.Context) { writeRoguelikeError(c, internal) }},
		{"encounter_state_error", 500, func(c *gin.Context) {
			writeEncounterError(c, internal, "не удалось применить операцию")
		}},
		{"canonical_session_error", 500, func(c *gin.Context) { writeCanonicalError(c, internal) }},
		{"runtime_command_failed", 500, func(c *gin.Context) { writeCharacterRuntimeCommandError(c, internal) }},
		{"encounter_operation_rejected", 409, func(c *gin.Context) {
			writeEncounterError(c, &encounterAccessError{Status: 409, Message: "персонаж уже добавлен в этот бой"}, "не удалось применить операцию")
		}},
		{"runtime_revision_conflict", 409, func(c *gin.Context) {
			writeCharacterRuntimeCommandError(c, &characterRuntimeCommandError{
				Status: 409, Code: "runtime_revision_conflict", Message: "конфликт версий", CharacterID: "hero",
				ExpectedRuntimeRevision: &expected, ActualRuntimeRevision: &actual,
			})
		}},
		{"gameplay_error", 409, func(c *gin.Context) {
			writeRoguelikeError(c, roguelikeError(409, "bad\nprivate-code", "отказ"))
		}},
	} {
		t.Run(tc.code, func(t *testing.T) {
			audit.Reset()
			router := gin.New()
			router.Use(RequestIDMiddleware(), MutationAuditMiddleware())
			router.GET("/read", tc.handler)
			res := httptest.NewRecorder()
			router.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/read?token=private-token", nil))
			id := res.Header().Get("X-Request-ID")
			var body gin.H
			if res.Code != tc.status || json.Unmarshal(res.Body.Bytes(), &body) != nil || body["code"] != tc.code ||
				body["error"] == nil || id == "" || body["request_id"] != id || strings.Contains(audit.String()+res.Body.String(), "private-") ||
				!strings.Contains(audit.String(), `request_id="`+id+`"`) || !strings.Contains(audit.String(), `error_code="`+tc.code+`"`) {
				t.Fatalf("unexpected error: %d %s log=%s", res.Code, res.Body, audit.String())
			}
			if tc.code == "runtime_revision_conflict" && (body["character_id"] != "hero" ||
				body["expected_runtime_revision"] != float64(expected) || body["actual_runtime_revision"] != float64(actual)) {
				t.Fatalf("lost runtime revision details: %s", res.Body)
			}
		})
	}
}
