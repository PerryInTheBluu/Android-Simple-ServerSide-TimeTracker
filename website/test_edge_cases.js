/**
 * Comprehensive Edge Case Test Suite for TimeTracker
 */
"use strict";
const fs = require("fs");
const assert = require("assert");

const html = fs.readFileSync(__dirname + "/index.html", "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

const elements = {};
function makeEl(id) {
  if (!elements[id]) {
    elements[id] = {
      id,
      value: "",
      textContent: "",
      innerHTML: "",
      disabled: false,
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); },
        toggle(c, force) { if (force !== undefined) { if (force) this.add(c); else this.remove(c); } else { if (this.contains(c)) this.remove(c); else this.add(c); } }
      },
      addEventListener() {},
      querySelector(sel) { if (!this._qs) this._qs = {}; if (!this._qs[sel]) { this._qs[sel] = makeEl(this.id + " " + sel); } return this._qs[sel]; },
      style: {}
    };
  }
  return elements[id];
}

global.document = {
  getElementById: makeEl,
  createElement: () => ({ style: {}, classList: { add(){}, remove(){} } }),
  documentElement: { setAttribute() {} }
};
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || ""; },
  setItem(k, v) { this._store[k] = String(v); },
  removeItem(k) { delete this._store[k]; },
  clear() { this._store = {}; }
};
global.location = { hash: "", origin: "http://127.0.0.1:8765", pathname: "/" };

const pullData = JSON.parse(fs.readFileSync(__dirname + "/test_dataset_10days.json", "utf8"));
global.fetch = async () => ({
  ok: true,
  status: 200,
  json: async () => pullData,
  text: async () => JSON.stringify(pullData)
});

const vm = require("vm");
vm.runInThisContext(script);

async function runEdgeCaseTests() {
  console.log("=================================================");
  console.log("RUNNING TIMETRACKER EDGE CASE VERIFICATION SUITE");
  console.log("=================================================");

  makeEl("token").value = "test-token";
  await load();
  assert(DATA !== null, "DATA must be loaded");

  // TEST 1: Midnight Crossing in Day View
  console.log("\n[Test 1] Midnight Crossing Handling in Day Calendar & Summary...");
  {
    // The dataset contains an entry on read: 2026-10-04 23:15 to 2026-10-05 01:00 (105 min total)
    // 1. Check Oct 4
    CALENDAR_DATE = new Date("2026-10-04T12:00:00");
    makeEl("shiftStart").value = "6";
    makeEl("shiftEnd").value = "24";
    renderTodayTimeline();
    const dayCalOct4 = makeEl("dayCalInner").innerHTML;
    assert(dayCalOct4.includes("read"), "Day calendar on Oct 4 must render read entry");
    assert(dayCalOct4.includes("23:15–24:00"), "Day calendar on Oct 4 must clip end to 24:00");
    const summaryOct4 = makeEl("todaySummary").textContent;
    console.log("  -> Oct 4 Summary:", summaryOct4);
    assert(summaryOct4.includes("13 h") || summaryOct4.includes("13,"), "Oct 4 summary must only include the 45m of read (not 1h45m)");

    // 2. Check Oct 5 with shiftStart = 0
    CALENDAR_DATE = new Date("2026-10-05T12:00:00");
    makeEl("shiftStart").value = "0";
    makeEl("shiftEnd").value = "24";
    renderTodayTimeline();
    const dayCalOct5 = makeEl("dayCalInner").innerHTML;
    assert(dayCalOct5.includes("read"), "Day calendar on Oct 5 must render read entry when shift includes 00:00");
    assert(dayCalOct5.includes("00:00–01:00"), "Day calendar on Oct 5 must clip start to 00:00");
    const summaryOct5 = makeEl("todaySummary").textContent;
    console.log("  -> Oct 5 Summary:", summaryOct5);
    assert(summaryOct5.includes("21,5 h"), "Oct 5 summary must only include the 60m of read (not 1h45m)");
    console.log("  ✓ Test 1 Passed: Midnight crossing clips correctly without double counting.");
  }

  // TEST 2: Out of Hours Detection
  console.log("\n[Test 2] Out of Hours Alert Banner...");
  {
    // With shiftStart = 6 and shiftEnd = 23 on Oct 5:
    CALENDAR_DATE = new Date("2026-10-05T12:00:00");
    makeEl("shiftStart").value = "6";
    makeEl("shiftEnd").value = "23";
    renderTodayTimeline();
    const oohOct5 = makeEl("outOfHoursBanner").innerHTML;
    assert(oohOct5.includes("read"), "Out of hours banner must capture the 00:00-01:00 read entry on Oct 5");
    assert(oohOct5.includes("06:00–23:00"), "Banner must display the active shift hours (06:00–23:00)");

    // With shiftStart = 0 and shiftEnd = 24:
    makeEl("shiftStart").value = "0";
    makeEl("shiftEnd").value = "24";
    renderTodayTimeline();
    const oohOct5Wide = makeEl("outOfHoursBanner").innerHTML;
    assert(!oohOct5Wide.includes("read"), "Banner must NOT flag read when shift covers 00:00-01:00");
    console.log("  ✓ Test 2 Passed: Out of hours banner responds dynamically to configured shift.");
  }

  // TEST 3: Micro-slot Collisions & Hover Readability
  console.log("\n[Test 3] Micro-slots & Hover Readability...");
  {
    // 2026-10-02 has 4 sequential 2-minute micro slots (commute, bio, pause, social)
    CALENDAR_DATE = new Date("2026-10-02T12:00:00");
    makeEl("shiftStart").value = "6";
    makeEl("shiftEnd").value = "23";
    renderTodayTimeline();
    const dayCalOct2 = makeEl("dayCalInner").innerHTML;
    assert(dayCalOct2.includes("commute"), "Oct 2 must render commute slot");
    assert(dayCalOct2.includes("bio"), "Oct 2 must render bio slot");
    assert(dayCalOct2.includes("pause"), "Oct 2 must render pause slot");
    assert(dayCalOct2.includes("social"), "Oct 2 must render social slot");
    // Check that box height has a minimum and never collapses to 0
    assert(!dayCalOct2.includes("height:0"), "Slots must not collapse to 0 height");
    // Sequential non-overlapping micro slots must stay single-column (no width:calc(50% ...))
    assert(!dayCalOct2.includes("width:calc(50.0%"), "Sequential non-overlapping slots must NOT split into 2 columns");
    assert(!dayCalOct2.includes("width:calc(25.0%"), "Sequential non-overlapping micro slots must NOT split into 4 columns");
    // Untracked gaps on Oct 2 must render as clickable 'Nicht verfolgt' blocks
    assert(dayCalOct2.includes("dayCalSlotUntracked"), "Day calendar must render untracked gaps");
    assert(dayCalOct2.includes("Nicht verfolgt"), "Untracked gap must display 'Nicht verfolgt'");
    assert(dayCalOct2.includes("openManualAttendanceModal('','2026-10-02'"), "Untracked gap must open assign modal");
    console.log("  ✓ Test 3 Passed: Micro slots stay single-column and untracked gaps are clickable.");
  }

  // TEST 4: Week View & Table Attendance Consistency
  console.log("\n[Test 4] Attendance Consistency Across Week View, Table, and CSV...");
  {
    // Pin explicit 10-day dataset date window so the test is independent of today's wall-clock date
    makeEl("from").value = "2026-09-26";
    makeEl("to").value = "2026-10-06";
    // Render the analytics view
    render();
    const attHtml = makeEl("attendance").innerHTML;
    const weeksHtml = makeEl("weeks").innerHTML;
    const csvContent = buildCsv();

    // Check that get2 Übung on 2026-09-29 is marked missed
    assert(attHtml.includes("get2"), "Attendance table must include get2");
    assert(attHtml.includes("class='cell m'"), "Attendance table must show red missed cell for get2 Übung");

    // Check CSV week attendance lines
    const csvLines = csvContent.split("\r\n");
    const weekSectionIdx = csvLines.findIndex((l) => l.includes("Termine pro Woche"));
    assert(weekSectionIdx !== -1, "CSV must contain 'Termine pro Woche' section");
    const weekRows = [];
    for (let i = weekSectionIdx + 2; i < csvLines.length; i++) {
      if (!csvLines[i] || csvLines[i].startsWith('"Gesamt')) break;
      weekRows.push(csvLines[i]);
    }
    console.log("  -> CSV Week Attendance Rows:\n    " + weekRows.join("\n    "));
    let totalExp = 0, totalAtt = 0, totalMiss = 0, totalUp = 0;
    for (const r of weekRows) {
      const parts = r.split(";").map((p) => p.replace(/"/g, ""));
      totalExp += parseInt(parts[1], 10);
      totalAtt += parseInt(parts[2], 10);
      totalMiss += parseInt(parts[3], 10);
      totalUp += parseInt(parts[4], 10);
    }
    console.log(`  -> Sum across weeks: expected=${totalExp}, attended=${totalAtt}, missed=${totalMiss}, upcoming=${totalUp}`);
    assert.strictEqual(totalExp, 15, "Total expected timetable events must be 15");
    assert.strictEqual(totalAtt, 12, "Total attended timetable events must be 12");
    assert.strictEqual(totalMiss + totalUp, 3, "Total remaining non-attended events must be 3");
    console.log("  ✓ Test 4 Passed: Week view, table, and CSV are 100% consistent.");
  }

  // TEST 5: Pure Self-Study Module Handling
  console.log("\n[Test 5] Pure Self-Study Module (Strömi)...");
  {
    const attHtml = makeEl("attendance").innerHTML;
    const goalsHtml = makeEl("goals").innerHTML;
    assert(attHtml.includes("strömi") || attHtml.includes("stromi"), "Attendance table must include strömi");
    assert(attHtml.includes("Reines Selbststudium"), "Strömi must be identified as Reines Selbststudium");
    assert(goalsHtml.includes("strömi") || goalsHtml.includes("stromi"), "Goals table must include strömi");
    assert(goalsHtml.includes("kein Stundenplan-Eintrag"), "Goals table must flag that strömi has no timetable events");
    console.log("  ✓ Test 5 Passed: Pure self-study subject handled gracefully without timetable events.");
  }

  // TEST 6: Donut Chart Selection & Inspector
  console.log("\n[Test 6] Donut Chart & Activity Inspector...");
  {
    const donutHtml = makeEl("activitiesDonut").innerHTML;
    assert(donutHtml.includes("<svg class='donutSvg'"), "Donut SVG must be rendered");
    assert(donutHtml.includes("sleep"), "Donut must include sleep activity");
    // Trigger slice selection
    const sleepAct = DATA.activities.find((a) => a.name === "sleep");
    selectDonutActivity(sleepAct.id);
    const inspectorHtml = makeEl("donutActivityInspector").innerHTML;
    assert(inspectorHtml.includes("sleep"), "Inspector must show selected sleep activity");
    assert(inspectorHtml.includes("Einträge im Zeitraum"), "Inspector must list entries in the period");
    selectDonutActivity(null); // reset
    console.log("  ✓ Test 6 Passed: Donut chart and activity inspector respond correctly.");
  }

  // TEST 7: Notes Explorer Search Filtering
  console.log("\n[Test 7] Notes Explorer Search...");
  {
    makeEl("notesSearchInput").value = "Clean Code";
    renderNotesExplorer();
    const notesHtml = makeEl("notesExplorerList").innerHTML;
    assert(notesHtml.includes("Clean Code"), "Notes explorer must find matching note 'Clean Code'");
    makeEl("notesSearchInput").value = "NonExistentKeywordXYZ";
    renderNotesExplorer();
    const emptyHtml = makeEl("notesExplorerList").innerHTML;
    assert(emptyHtml.includes("Keine Notizen gefunden"), "Notes explorer must show friendly empty state when no notes match");
    console.log("  ✓ Test 7 Passed: Notes explorer searches accurately and handles empty states.");
  }

  // TEST 8: Tag Picker & Android-Compatible Tag Encoding
  console.log("\n[Test 8] Tag Picker on Lernen & Android JSON Tag Formatting...");
  {
    const learnAct = DATA.activities.find((a) => a.name.toLowerCase().includes("get")) || DATA.activities[0];
    const origTags = DATA.tags;
    DATA.tags = [
      { id: "tag-1", name: "Thermodynamik", color_id: 10, archived: false, sort_order: 0, activity_ids: [learnAct.id] },
      { id: "x'\" onclick=alert(1)", name: "<img src=x onerror=alert(1)>", color: "red;background:url(evil)", archived: false, sort_order: 1, activity_ids: [learnAct.id] },
    ];
    const promptTags = getPromptTagsForActivity(learnAct.id);
    assert.strictEqual(promptTags.length, 2, "Activity with linked tags must return prompt tags");
    openTagPickerModal(learnAct.id);
    assert(!makeEl("tagPickerModal").classList.contains("hide"), "Tag picker modal must open");
    const chipsHtml = makeEl("tagPickerChips").innerHTML;
    assert(chipsHtml.includes("Thermodynamik"), "Tag picker must show Thermodynamik chip");
    assert(!chipsHtml.includes("<img"), "Tag name must be HTML-escaped against XSS");
    assert(!chipsHtml.includes('onclick="'), "Tag picker chips must not embed inline onclick handlers");
    assert(chipsHtml.includes('data-tag-id="x&#39;&quot; onclick=alert(1)"'), "Tag ID quotes must be escaped inside data-tag-id");
    assert(!chipsHtml.includes("url(evil)"), "Tag CSS color must be sanitized against style injection");
    const encoded = encodeTagIdsForSync(["tag-1"]);
    assert.strictEqual(encoded, '[{"id":"tag-1","value":null}]', "Tags must encode in Android SyncEngine JSON format");
    const names = formatEntryTagNames({ tags: encoded });
    assert.deepStrictEqual(names, ["Thermodynamik"], "formatEntryTagNames must resolve JSON tag IDs to tag names");
    closeTagPickerModal();
    DATA.tags = origTags;
    console.log("  ✓ Test 8 Passed: Tag picker modal, JSON tag encoding, and tag display work cleanly.");
  }

  // TEST 9: Same-minute boundary & running-timer seconds matching original app
  console.log("\n[Test 9] Same-minute boundary & running-timer gap semantics...");
  {
    const origEntries = DATA.time_entries;
    const origDate = CALENDAR_DATE;
    const actA = DATA.activities[0];
    const actB = DATA.activities[1] || DATA.activities[0];
    const testDay = "2026-10-03";
    const mkIso = (hh, mm, ss) => `${testDay}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;

    // 9a: Finished entries sharing the same minute (including a 10:15:30 slight overlap inside minute 10:15)
    DATA.time_entries = [
      { id: "m1", activity_id: actA.id, started_at: mkIso(10, 0, 0), ended_at: mkIso(10, 15, 42), duration_seconds: 942, comment: "" },
      { id: "m2", activity_id: actB.id, started_at: mkIso(10, 15, 30), ended_at: mkIso(10, 30, 0), duration_seconds: 870, comment: "" },
    ];
    CALENDAR_DATE = new Date(`${testDay}T12:00:00`);
    makeEl("shiftStart").value = "6";
    makeEl("shiftEnd").value = "23";
    renderTodayTimeline();
    const html9a = makeEl("dayCalInner").innerHTML;
    assert(!html9a.includes("width:calc(50.0%"), "Finished entries in same minute must stay single-column");

    // 9b: Short entry entirely inside minute 10:15 followed by entry starting in minute 10:15
    DATA.time_entries = [
      { id: "m3", activity_id: actA.id, started_at: mkIso(10, 15, 5), ended_at: mkIso(10, 15, 45), duration_seconds: 40, comment: "" },
      { id: "m4", activity_id: actB.id, started_at: mkIso(10, 15, 45), ended_at: mkIso(10, 30, 0), duration_seconds: 855, comment: "" },
    ];
    renderTodayTimeline();
    const html9b = makeEl("dayCalInner").innerHTML;
    assert(!html9b.includes("width:calc(50.0%"), "Zero-minute floored entry followed by entry in same minute must stay single-column");

    // 9c: Finished entry ending at 10:15:42 + running entry starting at 10:15:42 keep small seconds gap while running, then snap seamlessly once finished
    const now = new Date();
    const todayIso = localDateStr(now);
    const finStart = new Date(now.getTime() - 10 * 60 * 1000);
    const boundary = new Date(now.getTime() - 2 * 60 * 1000);
    boundary.setSeconds(42, 0);
    const runStartMinExact = boundary.getHours() * 60 + boundary.getMinutes() + boundary.getSeconds() / 60;
    const finEndMinFloored = boundary.getHours() * 60 + boundary.getMinutes();

    const dayStart = new Date(`${todayIso}T00:00:00`);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayStart.getDate() + 1);

    const finSlot = calendarSlotMinutes(finStart, boundary, dayStart, dayEnd, false);
    const runSlot = calendarSlotMinutes(boundary, now, dayStart, dayEnd, true);
    assert.strictEqual(finSlot.eMinutes, finEndMinFloored, "Finished entry drops seconds at end");
    assert(Math.abs(runSlot.sMinutes - runStartMinExact) < 0.001, "Running entry preserves exact seconds at start");
    assert(runSlot.sMinutes > finSlot.eMinutes, "Running entry starts slightly below finished entry (few seconds gap)");

    const stoppedSlot = calendarSlotMinutes(boundary, now, dayStart, dayEnd, false);
    assert.strictEqual(stoppedSlot.sMinutes, finSlot.eMinutes, "Once stopped, later entry snaps seamlessly to previous minute");

    DATA.time_entries = origEntries;
    CALENDAR_DATE = origDate;
    console.log("  ✓ Test 9 Passed: Same-minute boundary & running-timer seconds match original app.");
  }

  // TEST 10: Uni tile tab splitting & auto-hide
  console.log("\n[Test 10] Uni tile tab splitting & auto-hide...");
  {
    const origCats = DATA.categories;
    const origActs = DATA.activities;
    const origTab = TILE_TAB;

    DATA.categories = [{ id: "cat-uni-1", name: "Uni", color_id: 4, sort_order: 0 }];
    DATA.activities = [
      { id: "a-main", name: "Pause", color_id: 1, sort_order: 0, archived: false, category: "[]" },
      { id: "a-uni", name: "Thermo", color_id: 0, sort_order: 1, archived: false, category: '["cat-uni-1"]' },
    ];

    setTileTab("main");
    assert(!makeEl("tileTabsBar").classList.contains("hide"), "Tab bar must be visible when active Uni activities exist");
    const mainHtml = makeEl("activityTiles").innerHTML;
    assert(mainHtml.includes("Pause"), "Main tab must render Pause");
    assert(!mainHtml.includes("Thermo"), "Main tab must exclude Uni activity Thermo");

    setTileTab("uni");
    const uniHtml = makeEl("activityTiles").innerHTML;
    assert(uniHtml.includes("Thermo"), "Uni tab must render Thermo");
    assert(!uniHtml.includes("Pause"), "Uni tab must exclude main activity Pause");

    // Archive Uni activity -> tab bar must auto-hide and fall back to main
    DATA.activities[1].archived = true;
    renderActivityTiles();
    assert(makeEl("tileTabsBar").classList.contains("hide"), "Tab bar must auto-hide when no active Uni activities remain");
    assert(makeEl("activityTiles").innerHTML.includes("Pause"), "Single-tab fallback must still render Pause");

    DATA.categories = origCats;
    DATA.activities = origActs;
    setTileTab(origTab);
    console.log("  ✓ Test 10 Passed: Uni tile tab splitting and auto-hide work cleanly.");
  }

  // TEST 11: Full Dashboard Tag Integration (Filters, Analytics Table, Donut Inspector, Week, History, Notes)
  console.log("\n[Test 11] Full Dashboard Tag Integration...");
  {
    const learnAct = DATA.activities.find((a) => !a.archived) || DATA.activities[0];
    const origTags = DATA.tags;
    const origEntries = DATA.time_entries;
    const sampleDay = "2026-10-02";
    DATA.tags = [
      { id: "tag-math", name: "Mathematik", color_id: 6, archived: false, sort_order: 0, activity_ids: [learnAct.id] },
      { id: "tag-inf", name: "Informatik", color_id: 10, archived: false, sort_order: 1, activity_ids: [learnAct.id] },
    ];
    DATA.time_entries = [
      ...origEntries,
      {
        id: "tag-test-1",
        activity_id: learnAct.id,
        started_at: sampleDay + "T09:00:00+00:00",
        ended_at: sampleDay + "T10:30:00+00:00",
        duration_seconds: 5400,
        comment: "Lineare Algebra Blatt",
        tags: '[{"id":"tag-math","value":null}]',
      },
      {
        id: "tag-test-2",
        activity_id: learnAct.id,
        started_at: sampleDay + "T11:00:00+00:00",
        ended_at: sampleDay + "T12:00:00+00:00",
        duration_seconds: 3600,
        comment: "Algorithmen Vorlesung",
        tags: "Informatik",
      },
    ];
    makeEl("from").value = sampleDay;
    makeEl("to").value = sampleDay;
    render();

    assert(makeEl("filterTags").innerHTML.includes("#Mathematik"), "Filter bar must show #Mathematik chip");
    assert(makeEl("tagsTable").innerHTML.includes("Mathematik"), "Zeit pro Tag table must list Mathematik");
    assert(makeEl("tagsTable").innerHTML.includes("Informatik"), "Zeit pro Tag table must list Informatik");

    // Donut Inspector tag summary & badges
    selectDonutActivity(learnAct.id);
    const inspHtml = makeEl("donutActivityInspector").innerHTML;
    assert(inspHtml.includes("Mathematik:") && inspHtml.includes("Informatik:"), "Donut inspector must show per-tag summary");
    assert(inspHtml.includes("tagBadge"), "Donut inspector rows must show tag badges");
    selectDonutActivity(null);

    // Filter by tag
    cycleFilter(FILTER.tags, "tag-math");
    assert.strictEqual(LAST.filteredEntries.length, 1, "Filtering by tag-math must leave only 1 entry");
    assert.strictEqual(LAST.filteredEntries[0].raw.id, "tag-test-1");
    FILTER.tags = {};
    saveFilter();
    render();

    // Week view
    CALENDAR_DATE = new Date(sampleDay + "T12:00:00");
    CALENDAR_VIEW_MODE = "week";
    renderDayCalendar([], { [learnAct.id]: learnAct });
    assert(makeEl("dayCalInner").innerHTML.includes("Mathematik"), "Week view must render entry tags");
    CALENDAR_VIEW_MODE = "day";

    // Notes explorer search by tag name & badge display
    makeEl("notesSearchInput").value = "Mathematik";
    renderNotesExplorer();
    const notesHtml = makeEl("notesExplorerList").innerHTML;
    assert(notesHtml.includes("Lineare Algebra Blatt") && notesHtml.includes("Mathematik"), "Notes explorer must search and render tags");
    makeEl("notesSearchInput").value = "";

    // History accordion tag badges & edit modal button
    openHistoryDays.add(sampleDay);
    renderHistoryAccordion();
    const histHtml = makeEl("historyAccordionList").innerHTML;
    assert(histHtml.includes("Mathematik") && histHtml.includes("openEditEntryModal('tag-test-1')"), "History accordion must show tags and edit button");
    openHistoryDays.delete(sampleDay);

    DATA.tags = origTags;
    DATA.time_entries = origEntries;
    render();
    console.log("  ✓ Test 11 Passed: Filters, tagsTable, Donut Inspector, Week, Notes, and History support tags.");
  }

  // TEST 12: Dedicated Todos Tab (Sections, Filters, Search, Priority, Sync Payload)
  console.log("\n[Test 12] Dedicated Todos Tab & Extended Todo Sync Payload...");
  {
    const origTodos = DATA.timetable_todos;
    const todayIso = localDateStr(new Date());
    const pastIso = "2025-01-10";
    const learnAct = DATA.activities.find((a) => !a.archived) || DATA.activities[0];
    DATA.timetable_todos = [
      { id: "td-overdue", event_sync_id: null, activity_sync_id: learnAct.id, date: pastIso, text: "Altklausur rechnen", notes: "Aufgabe 1-3", priority: 2, done: false, type: 2 },
      { id: "td-today", event_sync_id: null, activity_sync_id: learnAct.id, date: todayIso, text: "Skript lesen", notes: "", priority: 1, done: false, type: 0 },
      { id: "td-done", event_sync_id: null, activity_sync_id: learnAct.id, date: todayIso, text: "Abgegeben", notes: "", priority: 0, done: true, type: 2 },
    ];
    switchTab("todos");
    const htmlOpen = makeEl("todosFullList").innerHTML;
    assert(htmlOpen.includes("Überfällig (1)") && htmlOpen.includes("Heute (1)"), "Todos tab must group Overdue and Today sections");
    assert(htmlOpen.includes("Dringend") && htmlOpen.includes("Altklausur rechnen"), "Todos tab must render priority and title");
    assert(!htmlOpen.includes("Abgegeben"), "Open filter must hide completed todos");

    setTodoTabFilter("overdue");
    assert(makeEl("todosFullList").innerHTML.includes("Altklausur rechnen") && !makeEl("todosFullList").innerHTML.includes("Skript lesen"), "Overdue filter must isolate overdue todos");

    setTodoTabFilter("done");
    assert(makeEl("todosFullList").innerHTML.includes("Abgegeben"), "Done filter must show completed todos");

    setTodoTabFilter("open");
    makeEl("todoSearchInput").value = "Aufgabe 1-3";
    renderTodosTab();
    assert(makeEl("todosFullList").innerHTML.includes("Altklausur rechnen") && !makeEl("todosFullList").innerHTML.includes("Skript lesen"), "Search must match todo notes");
    makeEl("todoSearchInput").value = "";

    const syncPayload = buildTodoSyncPayload(DATA.timetable_todos[0]);
    assert.strictEqual(syncPayload.priority, 2);
    assert.strictEqual(syncPayload.notes, "Aufgabe 1-3");
    assert.strictEqual(syncPayload.activity_sync_id, learnAct.id);

    DATA.timetable_todos = origTodos;
    switchTab("tracking");
    render();
    console.log("  ✓ Test 12 Passed: Dedicated Todos tab filters, groups, searches, and serializes sync payloads.");
  }

  // TEST 13: Dashboard Retroactive Tag Edit & Future-Ending Fixed Activity Visibility
  console.log("\n[Test 13] Retroactive tag edit modal & future-ending fixed activity...");
  {
    const origEntries = DATA.time_entries;
    const origTags = DATA.tags;
    const origDate = CALENDAR_DATE;
    const origTimer = CURRENT_TIMER;
    const act = DATA.activities.find((a) => !a.archived) || DATA.activities[0];
    // Ganzen Tag spannen (00:00–23:59), damit der Test unabhängig von der aktuellen
    // Uhrzeit ist: Eintrag ist immer "aktiv" (findActiveFixedEntry vs. Date.now())
    // und rendert im Tageskalender (clippt ins Schichtfenster 06:00–23:00)
    const now = new Date();
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const startDt = new Date(base.getTime() - 20 * 60 * 1000);
    const futureEndDt = new Date(base.getTime() + 23 * 60 * 60 * 1000 + 59 * 60 * 1000);

    DATA.tags = [
      { id: "tag-retro", name: "Nachgepflegt", color_id: 2, archived: false, sort_order: 0, activity_ids: [act.id] },
    ];
    const futureEntry = {
      id: "future-fixed-1",
      activity_id: act.id,
      started_at: startDt.toISOString(),
      ended_at: futureEndDt.toISOString(),
      duration_seconds: 5400,
      comment: "Vorlesung fest",
      tags: '[{"id":"tag-retro","value":null}]',
    };
    DATA.time_entries = [...origEntries, futureEntry];

    // Visible in Day View & Week View & Timer Banner
    CALENDAR_DATE = new Date(base);
    CALENDAR_VIEW_MODE = "day";
    renderTodayTimeline();
    assert(makeEl("dayCalInner").innerHTML.includes("future-fixed-1") && makeEl("dayCalInner").innerHTML.includes("Nachgepflegt"), "Future-ending entry and tag must render in Day view");

    CALENDAR_VIEW_MODE = "week";
    renderDayCalendar([], { [act.id]: act });
    assert(makeEl("dayCalInner").innerHTML.includes("future-fixed-1"), "Future-ending entry must render in Week view");
    CALENDAR_VIEW_MODE = "day";

    renderTimerState({ running: false, entry: null });
    assert(!makeEl("runningTimerBar").classList.contains("hide"), "Top banner must stay visible for active fixed-duration entry");
    assert(makeEl("timerStatusLabel").textContent.includes("Läuft bis"), "Status label must display Läuft bis ...");
    assert(!makeEl("timerActivityDisplay").innerHTML.includes("Tags / Bearbeiten"), "Top banner must not render separate Tags / Bearbeiten button");
    assert(makeEl("timerActivityDisplay").innerHTML.includes("openEditEntryModal('future-fixed-1')"), "Top banner must make active activity clickable to open edit modal");

    // openEditEntryModal finds CURRENT_TIMER.entry even if not yet in DATA.time_entries
    const liveRun = {
      id: "live-only-1",
      activity_id: act.id,
      started_at: startDt.toISOString(),
      ended_at: null,
      duration_seconds: 0,
      comment: "Live",
      tags: '[{"id":"tag-retro","value":null}]',
    };
    CURRENT_TIMER = { running: true, entry: liveRun };
    openEditEntryModal("live-only-1");
    assert.strictEqual(makeEl("editEntryId").value, "live-only-1");
    assert(makeEl("editEntryTags").innerHTML.includes("Nachgepflegt"), "Edit modal must populate tag chips for live entry");

    // Reject < 60s / inverted end time in saveEditEntry without calling fetch
    let fetchCalled = false;
    const origFetch = global.fetch;
    global.fetch = async () => { fetchCalled = true; return { ok: true, json: async () => ({}) }; };
    makeEl("token").value = "tok";
    makeEl("editEntryDate").value = localDateStr(startDt);
    makeEl("editEntryStartTime").value = "10:00";
    makeEl("editEntryEndTime").value = "09:50";
    await saveEditEntry();
    assert(!fetchCalled, "Invalid end time must not call fetch");
    assert(!makeEl("editEntryError").classList.contains("hide"), "Invalid end time must show error banner");
    closeEditEntryModal();
    global.fetch = origFetch;

    DATA.time_entries = origEntries;
    DATA.tags = origTags;
    CALENDAR_DATE = origDate;
    CURRENT_TIMER = origTimer;
    render();
    console.log("  ✓ Test 13 Passed: Retroactive tag edit modal and future-ending fixed entry visibility verified.");
  }

  // TEST 14: Strict Activity-Specific & General Tag Filtering (matching Android FilterSelectableTagsInteractor)
  console.log("\n[Test 14] Strict activity-specific & general tag filtering...");
  {
    const origActs = DATA.activities;
    const origTags = DATA.tags;
    const origEntries = DATA.time_entries;

    const actLunch = { id: "act-lunch", name: "lunch", color_id: 1, sort_order: 0, archived: false };
    const actExercise = { id: "act-exercise", name: "exercise", color_id: 2, sort_order: 1, archived: false };
    const actLernen = { id: "act-lernen", name: "Lernen", color_id: 3, sort_order: 2, archived: false };
    const actPause = { id: "act-pause", name: "Pause", color_id: 4, sort_order: 3, archived: false };
    DATA.activities = [actLunch, actExercise, actLernen, actPause];

    DATA.tags = [
      { id: "t-eat-yt", name: "Eat&Yt", color_id: 1, archived: false, sort_order: 0, activity_ids: [actLunch.id] },
      { id: "t-eat-no", name: "Eat&Nothing", color_id: 1, archived: false, sort_order: 1, activity_ids: [actLunch.id] },
      { id: "t-stretch", name: "stretch", color_id: 2, archived: false, sort_order: 2, activity_ids: [actExercise.id] },
      { id: "t-lifting", name: "lifting", color_id: 2, archived: false, sort_order: 3, activity_ids: [actExercise.id] },
      { id: "t-jogging", name: "jogging", color_id: 2, archived: false, sort_order: 4, activity_ids: [actExercise.id] },
      { id: "t-crt", name: "CRT", color_id: 3, archived: false, sort_order: 5, activity_ids: [actLernen.id] },
      { id: "t-thermo-arch", name: "Thermo", color_id: 5, archived: true, sort_order: 6, activity_ids: [] },
    ];

    const pauseEntry = {
      id: "entry-pause-1",
      activity_id: actPause.id,
      started_at: "2026-10-04T12:00:00+00:00",
      ended_at: "2026-10-04T12:15:00+00:00",
      duration_seconds: 900,
      comment: "",
      tags: "",
    };
    const exEntry = {
      id: "entry-ex-1",
      activity_id: actExercise.id,
      started_at: "2026-10-04T13:00:00+00:00",
      ended_at: "2026-10-04T13:45:00+00:00",
      duration_seconds: 2700,
      comment: "",
      tags: '[{"id":"t-lifting","value":null}]',
    };
    DATA.time_entries = [...origEntries, pauseEntry, exEntry];

    assert.deepStrictEqual(
      getPromptTagsForActivity(actLunch.id).map((t) => t.name),
      ["Eat&Yt", "Eat&Nothing"],
      "lunch must only expose Eat&* tags"
    );
    assert.deepStrictEqual(
      getPromptTagsForActivity(actExercise.id).map((t) => t.name),
      ["stretch", "lifting", "jogging"],
      "exercise must only expose stretch, lifting, jogging"
    );
    assert.deepStrictEqual(
      getPromptTagsForActivity(actLernen.id).map((t) => t.name),
      ["CRT"],
      "Lernen must only expose CRT"
    );
    assert.deepStrictEqual(
      getPromptTagsForActivity(actPause.id),
      [],
      "Pause must return no tags (archived general tags excluded)"
    );

    openEditEntryModal("entry-pause-1");
    assert.strictEqual(makeEl("editEntryTags").innerHTML, "", "Pause edit modal must render 0 tag chips");
    assert(makeEl("editEntryTagsRow").classList.contains("hide"), "Pause edit modal must hide tag section row");
    closeEditEntryModal();

    openEditEntryModal("entry-ex-1");
    assert(!makeEl("editEntryTagsRow").classList.contains("hide"), "Exercise edit modal must show tag section row");
    const exHtml = makeEl("editEntryTags").innerHTML;
    assert(exHtml.includes("stretch") && exHtml.includes("lifting") && exHtml.includes("jogging"), "Exercise edit modal must show exercise tags");
    assert(!exHtml.includes("Eat&amp;Yt") && !exHtml.includes("CRT"), "Exercise edit modal must not leak Eat or Lernen tags");
    assert(EDIT_ENTRY_SELECTED_TAGS.has("t-lifting"), "Exercise entry must preselect lifting");

    makeEl("editEntryActivitySelect").value = actPause.id;
    refreshModalTagPicker("editEntry");
    assert(!EDIT_ENTRY_SELECTED_TAGS.has("t-lifting"), "Switching to Pause must prune incompatible selected tags");
    assert.strictEqual(makeEl("editEntryTags").innerHTML, "", "Switching to Pause must clear modal tag chips");
    assert(makeEl("editEntryTagsRow").classList.contains("hide"), "Switching to Pause must hide modal tag row");
    closeEditEntryModal();

    // Active general tag (activity_ids: []) must appear for Pause too, matching Android FilterSelectableTagsInteractor
    DATA.tags.push({ id: "t-gen", name: "Allgemein", color_id: 7, archived: false, sort_order: 7, activity_ids: [] });
    assert(getPromptTagsForActivity(actPause.id).some((t) => t.name === "Allgemein"), "Active general tag must be selectable for Pause");
    openEditEntryModal("entry-pause-1");
    assert(!makeEl("editEntryTagsRow").classList.contains("hide"), "Pause edit modal must show tag row when active general tag exists");
    assert(makeEl("editEntryTags").innerHTML.includes("Allgemein"), "Pause edit modal must render active general tag");
    closeEditEntryModal();

    DATA.activities = origActs;
    DATA.tags = origTags;
    DATA.time_entries = origEntries;
    render();
    console.log("  ✓ Test 14 Passed: Strict activity-specific & general tag filtering matches Android.");
  }

  // TEST 15: Dashboard Repeat Last Distinct, No "[]" Tag, Calendar Dimensions (+50% H & 2x Label W), Side-by-Side Alltag/Uni
  console.log("\n[Test 15] Repeat Last Distinct, No [] Tag, Calendar Sizing & Responsive Split Tiles...");
  {
    const origActs = DATA.activities;
    const origCats = DATA.categories;
    const origTags = DATA.tags;
    const origEntries = DATA.time_entries;
    const origEvents = DATA.timetable_events;
    const origDate = CALENDAR_DATE;
    const origTimer = CURRENT_TIMER;
    const origCalMode = CALENDAR_VIEW_MODE;
    const origWidth = makeEl("timerCard").clientWidth;

    DATA.categories = [{ id: "cat-uni-15", name: "Uni", color_id: 4, sort_order: 0 }];
    const actA = { id: "a15-a", name: "Pause", color_id: 1, sort_order: 0, archived: false, category: "[]" };
    const actB = { id: "a15-b", name: "Programmieren", color_id: 2, sort_order: 1, archived: false, category: "[]" };
    const actUni = { id: "a15-u", name: "Werkstoffkunde", color_id: 3, sort_order: 2, archived: false, category: '["cat-uni-15"]' };
    DATA.activities = [actA, actB, actUni];
    DATA.tags = [
      { id: "t15-long", name: "Vorbereitung Klausur", color_id: 5, archived: false, sort_order: 0, activity_ids: [actUni.id] },
    ];
    const baseMs = Date.now() - 4 * 3600 * 1000;
    const iso = (offsetMin) => new Date(baseMs + offsetMin * 60000).toISOString();
    DATA.time_entries = [
      { id: "e15-1", activity_id: actB.id, started_at: iso(0), ended_at: iso(30), duration_seconds: 1800, comment: "vorletzte", tags: "[]" },
      { id: "e15-2", activity_id: actA.id, started_at: iso(30), ended_at: iso(45), duration_seconds: 900, comment: "letzte", tags: "[]" },
    ];

    // 1. No bogus "[]" tag on untagged entries
    assert.deepStrictEqual(resolveEntryTags({ tags: "[]" }), [], 'resolveEntryTags("[]") must return []');
    CALENDAR_DATE = new Date(baseMs);
    CALENDAR_VIEW_MODE = "day";
    DATA.timetable_events = [];
    renderTodayTimeline();
    const dayHtml = makeEl("dayCalInner").innerHTML;
    assert(!dayHtml.includes("[]"), "Day calendar must not render [] next to untagged activities");
    assert(!dayHtml.includes("dayCalPlanLane"), "Day calendar must hide empty Plan lane when day has no timetable events");

    // 2. Height +50% (baseHourHeight=72, CSS max-height: 870px) and tracked lane width = 2x max label
    assert(html.includes("max-height: 870px"), "Calendar container CSS max-height must be increased by 50% to 870px");
    const expectedSingle = measureDayCalLabelPx("Werkstoffkunde · Vorbereitung Klausur");
    const trackedW = computeTrackedSlotWidthPx([], { [actA.id]: actA, [actB.id]: actB, [actUni.id]: actUni });
    assert.strictEqual(trackedW, Math.max(220, Math.min(540, Math.round(expectedSingle * 2))), "Tracked lane width must be 2x longest activity+tag label");
    assert(dayHtml.includes("dayCalTrackLane") && dayHtml.includes("width:" + trackedW + "px"), "Day calendar track lane must apply computed 2x width");

    // 3. Repeat last skips currently running activity (vorletzte -> vorvorletzte)
    CURRENT_TIMER = { running: false, entry: null };
    assert.strictEqual(findLastFinishedEntry(getRunningActivityId()).id, "e15-2", "When idle, repeat picks latest finished");
    CURRENT_TIMER = { running: true, entry: { id: "run-15", activity_id: actA.id, started_at: iso(50), ended_at: null } };
    assert.strictEqual(findLastFinishedEntry(getRunningActivityId()).id, "e15-1", "When Pause is running, repeat walks back past Pause to Programmieren");
    updateRepeatLastButton();
    assert.strictEqual(makeEl("repeatLastActBtn").disabled, false);
    assert(makeEl("repeatLastActBtn").title.includes("Programmieren"), "Repeat button tooltip must name next distinct activity");

    // 4. Side-by-side Alltag + Uni when space allows, tabbed fallback when narrow / Week mode
    makeEl("timerCard").clientWidth = 760;
    renderActivityTiles();
    assert(makeEl("tileTabsBar").classList.contains("hide"), "Wide container must hide tab switcher");
    assert(makeEl("activityTiles").classList.contains("tilesSplitView"), "Wide container must use split tiles view");
    const splitHtml = makeEl("activityTiles").innerHTML;
    assert(splitHtml.includes('data-tile-group="main"') && splitHtml.includes('data-tile-group="uni"'), "Wide container must render Alltag and Uni panes side by side");

    makeEl("timerCard").clientWidth = 340;
    setCalendarViewMode("week");
    syncTileSplitLayout();
    assert(!makeEl("tileTabsBar").classList.contains("hide"), "Narrow / Week container must restore tab switcher");
    assert(!makeEl("activityTiles").classList.contains("tilesSplitView"), "Narrow / Week container must fall back to tabbed view");

    makeEl("timerCard").clientWidth = origWidth;
    DATA.activities = origActs;
    DATA.categories = origCats;
    DATA.tags = origTags;
    DATA.time_entries = origEntries;
    DATA.timetable_events = origEvents;
    CALENDAR_DATE = origDate;
    CURRENT_TIMER = origTimer;
    setCalendarViewMode(origCalMode || "day");
    render();
    console.log("  ✓ Test 15 Passed: Repeat Last Distinct, no [] tag, calendar sizing & responsive Alltag/Uni split verified.");
  }

  // TEST 16: Synced "Notizen beim Aktivitäts-Tracking" Toggle (Default OFF across Dashboard controls & views)
  console.log("\n[Test 16] Tracking Notes Toggle (Default OFF, hides note controls & entry comments)...");
  {
    const origActs = DATA.activities;
    const origEntries = DATA.time_entries;
    const origAppSettings = DATA.app_settings;
    const origTimer = CURRENT_TIMER;
    const origDate = CALENDAR_DATE;
    const origStored = localStorage.getItem("tt_tracking_notes_enabled");
    localStorage.removeItem("tt_tracking_notes_enabled");

    const actNote = { id: "a16-1", name: "Lesen", color_id: 2, sort_order: 0, archived: false };
    DATA.activities = [actNote];
    const nowIso = new Date().toISOString();
    // Eintrag auf 11:00–11:30 heute pinnen, damit er unabhängig von der Uhrzeit
    // im Schichtfenster (06:00–23:00) liegt und im Tageskalender rendert
    const dayBase = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate(), 11, 0, 0);
    const noteEntry = {
      id: "e16-note",
      activity_id: actNote.id,
      started_at: dayBase.toISOString(),
      ended_at: new Date(dayBase.getTime() + 1800000).toISOString(),
      duration_seconds: 1800,
      comment: "GeheimeTestNotiz",
      tags: "[]",
    };
    DATA.time_entries = [noteEntry];
    DATA.app_settings = [];
    CURRENT_TIMER = { running: true, entry: { id: "r16", activity_id: actNote.id, started_at: nowIso, comment: "LaufendeNotiz", tags: "[]" } };
    CALENDAR_DATE = new Date();
    CALENDAR_VIEW_MODE = "day";

    assert.strictEqual(isTrackingNotesEnabled(), false, "Tracking notes must default to OFF");
    render();
    renderTimerState(CURRENT_TIMER);
    openHistoryDays.add(localDateStr(new Date()));
    renderHistoryAccordion();

    for (const id of [
      "tileCommentInput",
      "runningCommentInput",
      "saveRunningCommentBtn",
      "tagPickerCommentRow",
      "editEntryCommentRow",
      "manualAttCommentRow",
      "notesExplorerCard",
    ]) {
      assert(makeEl(id).classList.contains("hide"), id + " must be hidden when tracking notes are OFF");
    }
    assert.strictEqual(makeEl("tabBtnNotes").querySelector(".tabLabel").textContent, "Verlauf", "Notes tab label must read Verlauf when notes are OFF");
    assert(!makeEl("timerActivityDisplay").innerHTML.includes("LaufendeNotiz"), "Running banner must hide comment when notes OFF");
    assert(!makeEl("dayCalInner").innerHTML.includes("GeheimeTestNotiz"), "Day calendar must hide comment when notes OFF");
    assert(!makeEl("historyAccordionList").innerHTML.includes("GeheimeTestNotiz"), "History must hide comment when notes OFF");

    // Synced app_settings enables notes and displays controls/comments
    DATA.app_settings = [{ id: "default", prefs: { showCommentInput: true } }];
    assert.strictEqual(isTrackingNotesEnabled(), true, "Synced showCommentInput=true must enable notes");
    render();
    renderTimerState(CURRENT_TIMER);
    renderHistoryAccordion();

    for (const id of [
      "tileCommentInput",
      "runningCommentInput",
      "saveRunningCommentBtn",
      "tagPickerCommentRow",
      "editEntryCommentRow",
      "manualAttCommentRow",
      "notesExplorerCard",
    ]) {
      assert(!makeEl(id).classList.contains("hide"), id + " must be visible when tracking notes are ON");
    }
    assert.strictEqual(makeEl("tabBtnNotes").querySelector(".tabLabel").textContent, "Notizen & Verlauf", "Notes tab label must include Notizen when notes ON");
    assert(makeEl("timerActivityDisplay").innerHTML.includes("LaufendeNotiz"), "Running banner must display comment when notes ON");
    assert(makeEl("dayCalInner").innerHTML.includes("GeheimeTestNotiz"), "Day calendar must display comment when notes ON");
    assert(makeEl("historyAccordionList").innerHTML.includes("GeheimeTestNotiz"), "History must display comment when notes ON");

    await onTrackingNotesToggleChange(false);
    assert.strictEqual(isTrackingNotesEnabled(), false, "Toggling notes OFF must immediately disable notes");
    assert(makeEl("tileCommentInput").classList.contains("hide"), "Toggling notes OFF must hide comment input");

    openHistoryDays.delete(localDateStr(new Date()));
    if (origStored) localStorage.setItem("tt_tracking_notes_enabled", origStored);
    else localStorage.removeItem("tt_tracking_notes_enabled");
    DATA.activities = origActs;
    DATA.time_entries = origEntries;
    DATA.app_settings = origAppSettings;
    CURRENT_TIMER = origTimer;
    CALENDAR_DATE = origDate;
    render();
    console.log("  ✓ Test 16 Passed: Tracking notes toggle (default OFF) syncs and hides all note UI & comments.");
  }

  // TEST 17: Uni Tile Lecture Corner Button & Quarter-Past Rounding
  console.log("\n[Test 17] Uni Tile Lecture Corner Button & Quarter-Past Rounding...");
  {
    const origActs = DATA.activities;
    const origCats = DATA.categories;
    const origTags = DATA.tags;
    const origTimer = CURRENT_TIMER;
    const origFetch = global.fetch;
    const origWidth = makeEl("timerCard").clientWidth;
    const origReorder = TILE_REORDER_MODE;

    const localMs = (h, m, s = 0) => new Date(2026, 11, 15, h, m, s, 0).getTime();

    // 1. Quarter-past rounding boundaries between 08:00 and 18:00
    let r = calculateUniLectureRange(localMs(8, 20, 35), 0);
    assert.strictEqual(r.startMs, localMs(8, 15, 0), "08:20 must snap to 08:15");
    assert.strictEqual(r.endMs, localMs(9, 45, 0), "08:15 + 90m must end at 09:45");
    assert.strictEqual(r.durationSec, 5400);

    r = calculateUniLectureRange(localMs(8, 5, 0), 0);
    assert.strictEqual(r.startMs, localMs(8, 15, 0), "08:05 lower bound must snap to 08:15");
    r = calculateUniLectureRange(localMs(8, 25, 59), 0);
    assert.strictEqual(r.startMs, localMs(8, 15, 0), "08:25 upper bound must snap to 08:15");
    r = calculateUniLectureRange(localMs(8, 4, 0), 0);
    assert.strictEqual(r.startMs, localMs(8, 4, 0), "08:04 must stay unrounded");
    r = calculateUniLectureRange(localMs(9, 0, 0), 0);
    assert.strictEqual(r.startMs, localMs(9, 0, 0), "09:00 must stay unrounded");
    assert.strictEqual(r.endMs, localMs(10, 30, 0), "09:00 + 90m must end at 10:30");
    r = calculateUniLectureRange(localMs(17, 20, 0), 0);
    assert.strictEqual(r.startMs, localMs(17, 15, 0), "17:20 must snap to 17:15");
    r = calculateUniLectureRange(localMs(18, 20, 0), 0);
    assert.strictEqual(r.startMs, localMs(18, 20, 0), "18:20 must stay unrounded");

    // 2. Render tile corner button only on Uni activities and outside reorder mode
    const uniCat = { id: "c17-uni", name: "Uni", color_id: 1, archived: false };
    const mainAct = { id: "a17-main", name: "Kochen", color_id: 2, sort_order: 0, archived: false, category: "[]" };
    const uniAct = {
      id: "a17-uni",
      name: "Thermodynamik",
      color_id: 4,
      sort_order: 1,
      archived: false,
      category: JSON.stringify([uniCat.id]),
    };
    const lectureTag = {
      id: "t17-lec",
      name: "Vorlesung",
      color_id: 3,
      archived: false,
      activity_ids: [],
      default_activity_ids: [],
    };
    DATA.categories = [uniCat];
    DATA.activities = [mainAct, uniAct];
    DATA.tags = [lectureTag];

    makeEl("timerCard").clientWidth = 760;
    TILE_REORDER_MODE = false;
    renderActivityTiles();
    const splitHtml = makeEl("activityTiles").innerHTML;
    assert(splitHtml.includes("tileHeaderRow"), "Uni tile must render header row");
    assert(splitHtml.includes("logUniLecture('a17-uni')"), "Uni tile must render lecture corner button");
    assert(!splitHtml.includes("logUniLecture('a17-main')"), "Non-Uni tile must not render lecture corner button");
    assert(splitHtml.includes("handleTileClick('a17-uni')"), "Rest of Uni tile must keep normal click handler");

    TILE_REORDER_MODE = true;
    renderActivityTiles();
    assert(!makeEl("activityTiles").innerHTML.includes("tileLectureBtn"), "Reorder mode must hide lecture corner button");
    TILE_REORDER_MODE = false;

    // 3. logUniLecture stops running timer seamlessly on snapped start (both forward 08:11->08:15 and backward 08:20->08:15)
    const calls = [];
    const origDateNow = Date.now;
    Date.now = () => localMs(8, 11, 0);
    CURRENT_TIMER = {
      running: true,
      entry: {
        id: "run-17-fwd",
        activity_id: mainAct.id,
        started_at: new Date(localMs(8, 10, 0)).toISOString(),
      },
    };
    global.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => pullData,
        text: async () => JSON.stringify(pullData),
      };
    };

    try {
      await logUniLecture(uniAct.id);
    } finally {
      Date.now = origDateNow;
    }

    const stopCall = calls.find((c) => c.url === "/api/timer/stop");
    const createCall = calls.find((c) => c.url === "/api/time-entries" && c.opts && c.opts.method === "POST");
    assert(stopCall, "logUniLecture must stop running timer first");
    const stopBody = JSON.parse(stopCall.opts.body);
    assert.strictEqual(stopBody.ended_at, new Date(localMs(8, 15, 0)).toISOString(), "Social started at 08:10 must stop at future-snapped 08:15");
    assert(createCall, "logUniLecture must POST /api/time-entries");
    const createBody = JSON.parse(createCall.opts.body);
    assert.strictEqual(createBody.activity_id, uniAct.id);
    assert.strictEqual(createBody.started_at, new Date(localMs(8, 15, 0)).toISOString());
    assert.strictEqual(createBody.ended_at, new Date(localMs(9, 45, 0)).toISOString());
    assert.strictEqual(createBody.duration_seconds, 5400);
    assert(createBody.tags.includes(lectureTag.id), "Lecture entry must carry Vorlesung tag");
    assert(makeEl("undoToast").innerHTML.includes("Vorlesung (08:15 bis 09:45)"), "Toast must confirm booked lecture range");

    // Backward snap 08:20 -> 08:15 with running timer since 08:00
    const backCalls = [];
    Date.now = () => localMs(8, 20, 0);
    CURRENT_TIMER = {
      running: true,
      entry: {
        id: "run-17-back",
        activity_id: mainAct.id,
        started_at: new Date(localMs(8, 0, 0)).toISOString(),
      },
    };
    global.fetch = async (url, opts) => {
      backCalls.push({ url, opts });
      return {
        ok: true,
        status: 200,
        json: async () => pullData,
        text: async () => JSON.stringify(pullData),
      };
    };
    try {
      await logUniLecture(uniAct.id);
    } finally {
      Date.now = origDateNow;
    }
    const backStopBody = JSON.parse(backCalls.find((c) => c.url === "/api/timer/stop").opts.body);
    assert.strictEqual(backStopBody.ended_at, new Date(localMs(8, 15, 0)).toISOString(), "Backward snap must also stop running timer at 08:15");

    global.fetch = origFetch;
    makeEl("timerCard").clientWidth = origWidth;
    DATA.activities = origActs;
    DATA.categories = origCats;
    DATA.tags = origTags;
    CURRENT_TIMER = origTimer;
    TILE_REORDER_MODE = origReorder;
    render();
    console.log("  ✓ Test 17 Passed: Uni tile lecture corner button, quarter-past rounding & booking verified.");
  }

  console.log("\n=================================================");
  console.log("ALL 17 EDGE CASE TESTS PASSED SUCCESSFULLY!");
  console.log("=================================================");
}

runEdgeCaseTests().catch((err) => {
  console.error("EDGE CASE TEST FAILED:", err);
  process.exit(1);
});
