package main

import (
	"encoding/json"
	"github.com/gin-gonic/gin"
	"net/url"
	"testing"
)

func handoutTestDocument(name string) map[string]any {
	return map[string]any{"version": 1, "name": name, "format": "S", "frontHeading": "Памятка", "frontFooter": "", "category": "Способность", "backName": name, "backFooter": "Bag of Holding", "imageUrl": "/images/icon.png",
		"front": []any{map[string]any{"id": "rules", "heading": "Эффект", "text": "**Правило**"}}, "back": []any{},
		"style": map[string]any{"fontSize": 9, "titleSize": 13, "smallSize": 6.5, "safeMm": 4, "lineHeight": 1.18, "blockGap": 2, "imageScale": 75, "paper": "#f4e8c9", "ink": "#3d2c1d", "edge": "#805a31", "night": "#211e19", "gold": "#c7a55c", "font": "sans", "align": "left"}}
}

func TestHandoutLibrarySearchFiltersAndPagination(t *testing.T) {
	t.Setenv("JWT_SECRET", characterV3AccessTestSecret)
	f := openCharacterV3AccessFixture(t)
	if err := f.db.AutoMigrate(&Handout{}); err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	registerHandoutRoutes(r, f.auth, f.db)
	owner, other := f.token(t, f.owner), f.token(t, f.other)
	create := func(token, format, printed, category, caption, rules, source string, public bool) Handout {
		t.Helper()
		d := handoutTestDocument("Новая раздатка")
		d["format"], d["backName"], d["category"], d["backFooter"] = format, printed, category, caption
		d["front"].([]any)[0].(map[string]any)["text"] = rules
		if source != "" {
			d["source"] = map[string]any{"kind": source, "id": "source-id", "name": printed}
		}
		response := performCharacterV3Request(t, r, "POST", "/api/handouts", token, map[string]any{"document": d, "public": public})
		var row Handout
		if response.Code != 201 || json.Unmarshal(response.Body.Bytes(), &row) != nil {
			t.Fatal(response.Body.String())
		}
		return row
	}
	small := create(owner, "S", "Точность", "Модификация", "ЭО", "Сервомоторы калибруются", "", false)
	spell := create(other, "M", "Туман", "Заклинание", "Мираж", "Скрывает силуэт", "spells", true)
	large := create(owner, "L", "Защита", "Памятка", "Мейв", "Стойкость", "effects", true)
	create(other, "S", "Точность чужая", "Секрет", "needle-private", "needle-private", "", false)
	query := func(token, values string, want int, ids ...string) {
		t.Helper()
		response := performCharacterV3Request(t, r, "GET", "/api/handouts?"+values, token, nil)
		var result struct {
			Rows  []Handout `json:"handouts"`
			Total int       `json:"total"`
		}
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &result) != nil {
			t.Fatal(response.Body.String())
		}
		if result.Total != want {
			t.Fatalf("%s: got %d, want %d", values, result.Total, want)
		}
		if ids != nil {
			if len(result.Rows) != len(ids) {
				t.Fatalf("%s: unexpected page size %d", values, len(result.Rows))
			}
			found := map[string]bool{}
			for _, row := range result.Rows {
				found[row.ID.String()] = true
			}
			for _, id := range ids {
				if !found[id] {
					t.Fatalf("%s: missing %s", values, id)
				}
			}
		}
	}
	for _, text := range []string{"Точность", "Модификация", "ЭО", "Сервомоторы"} {
		query(owner, "search="+url.QueryEscape(text), 1, small.ID.String())
	}
	query(owner, "format=M&source=spells&visibility=public", 1, spell.ID.String())
	query(owner, "format=L&source=effects&visibility=mine", 1, large.ID.String())
	query(owner, "source=custom&visibility=private", 1, small.ID.String())
	query(owner, "search=needle-private", 0)
	query("", "search="+url.QueryEscape("Точность"), 0)
	query("", "visibility=public&format=M", 1, spell.ID.String())
	for i := 0; i < 27; i++ {
		create(owner, "S", "Серия", "Карточка", "ЭО", "Проверка пагинации", "", true)
	}
	query(owner, "format=S&search="+url.QueryEscape("Серия")+"&page=2", 27)
	response := performCharacterV3Request(t, r, "GET", "/api/handouts?format=S&search="+url.QueryEscape("Серия")+"&page=2", owner, nil)
	var page struct {
		Rows []Handout `json:"handouts"`
	}
	_ = json.Unmarshal(response.Body.Bytes(), &page)
	if len(page.Rows) != 3 {
		t.Fatal("filter must precede pagination")
	}
	for _, filter := range []string{"format=XL", "source=unknown", "visibility=unknown"} {
		if performCharacterV3Request(t, r, "GET", "/api/handouts?"+filter, owner, nil).Code != 400 {
			t.Fatalf("accepted %s", filter)
		}
	}
	if performCharacterV3Request(t, r, "GET", "/api/handouts?visibility=private", "", nil).Code != 401 {
		t.Fatal("anonymous private filter")
	}
}
func TestHandoutValidation(t *testing.T) {
	for _, name := range []string{"Магия крови", "Астральный рывок"} {
		raw, _ := json.Marshal(handoutTestDocument(name))
		if !validHandout(raw) {
			t.Fatal("valid document rejected")
		}
	}
	for _, change := range []func(map[string]any){
		func(d map[string]any) { d["front"].([]any)[0].(map[string]any)["kind"] = "script" },
		func(d map[string]any) { d["style"].(map[string]any)["backFontSize"] = 0 },
		func(d map[string]any) { d["style"].(map[string]any)["backCategorySize"] = 4.9 },
		func(d map[string]any) { d["style"].(map[string]any)["backCategorySize"] = nil },
		func(d map[string]any) { d["style"].(map[string]any)["backFooterSize"] = 14.1 },
		func(d map[string]any) { d["style"].(map[string]any)["backFooterSize"] = "8" },
		func(d map[string]any) { d["style"].(map[string]any)["backFooterSize"] = nil },
		func(d map[string]any) { d["style"].(map[string]any)["backInk"] = "bad" },
		func(d map[string]any) { d["imageUrl"] = "javascript:alert(1)" },
		func(d map[string]any) { d["format"] = "XL" },
		func(d map[string]any) { d["back"] = []any{map[string]any{"id": "hidden", "text": "hidden"}} },
		func(d map[string]any) { d["style"].(map[string]any)["fontSize"] = 0 },
		func(d map[string]any) { d["frontHeading"] = map[string]string{"bad": "object"} },
	} {
		d := handoutTestDocument("Test")
		change(d)
		raw, _ := json.Marshal(d)
		if validHandout(raw) {
			t.Fatalf("accepted invalid document: %s", raw)
		}
	}
}
func TestHandoutOwnershipRevisionAndPersistence(t *testing.T) {
	t.Setenv("JWT_SECRET", characterV3AccessTestSecret)
	f := openCharacterV3AccessFixture(t)
	if err := f.db.AutoMigrate(&Handout{}); err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	registerHandoutRoutes(r, f.auth, f.db)
	owner, other := f.token(t, f.owner), f.token(t, f.other)
	request := func(method, path, token string, body any) int {
		return performCharacterV3Request(t, r, method, path, token, body).Code
	}
	d := handoutTestDocument("Магия крови")
	if request("POST", "/api/handouts", "", map[string]any{"document": d}) != 401 {
		t.Fatal("anonymous mutation")
	}
	created := performCharacterV3Request(t, r, "POST", "/api/handouts", owner, map[string]any{"document": d})
	var row Handout
	if created.Code != 201 || json.Unmarshal(created.Body.Bytes(), &row) != nil {
		t.Fatal(created.Body.String())
	}
	path := "/api/handouts/" + row.ID.String()
	for _, token := range []string{"", other} {
		if request("GET", path, token, nil) != 404 {
			t.Fatal("private document leaked")
		}
	}
	for _, method := range []string{"PUT", "DELETE"} {
		if request(method, path, other, map[string]any{"document": d, "revision": 1}) != 404 {
			t.Fatal("foreign mutation")
		}
	}
	d["name"] = "Отредактировано"
	d["frontLabel"] = "Моя памятка"
	d["sizeLabel"] = ""
	d["backNote"] = "G = ____"
	d["front"].([]any)[0].(map[string]any)["kind"] = "callout"
	d["backFooter"] = "Другая подпись"
	d["style"].(map[string]any)["backCategorySize"] = 9.0
	d["style"].(map[string]any)["backFooterSize"] = 10.0
	if request("PUT", path, owner, map[string]any{"document": d, "public": true, "revision": 1}) != 200 {
		t.Fatal("owner update")
	}
	if request("PUT", path, owner, map[string]any{"document": d, "revision": 1}) != 409 {
		t.Fatal("stale revision overwrote document")
	}
	loaded := performCharacterV3Request(t, r, "GET", path, "", nil)
	if loaded.Code != 200 || json.Unmarshal(loaded.Body.Bytes(), &row) != nil || row.Revision != 2 || row.Name != "Отредактировано" {
		t.Fatal(loaded.Body.String())
	}
	var saved map[string]any
	_ = json.Unmarshal(row.Document, &saved)
	if saved["backFooter"] != "Другая подпись" {
		t.Fatal("lost custom label")
	}
	if saved["frontLabel"] != "Моя памятка" || saved["backNote"] != "G = ____" {
		t.Fatal("lost editable print labels")
	}
	savedStyle := saved["style"].(map[string]any)
	if savedStyle["backCategorySize"] != 9.0 || savedStyle["backFooterSize"] != 10.0 || savedStyle["smallSize"] != 6.5 {
		t.Fatal("lost independent cover caption sizes or changed front typography")
	}
	list := performCharacterV3Request(t, r, "GET", "/api/handouts", "", nil)
	if list.Code != 200 {
		t.Fatal(list.Body.String())
	}
	if request("DELETE", path, owner, nil) != 204 || request("GET", path, owner, nil) != 404 {
		t.Fatal("delete access")
	}
	var count int64
	f.db.Unscoped().Model(&Handout{}).Where("id = ?", row.ID).Count(&count)
	if count != 1 {
		t.Fatal("physical deletion")
	}
}
