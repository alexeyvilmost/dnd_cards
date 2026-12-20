package main

// The worker keeps only the last 80 visible log entries. Accumulate confirmed
// records by monotonic sequence, outside the immutable combat/replay envelope.
// Held roll projections can be replaced, so wait for all decisions to settle.
type combatMemberStats struct {
	Damage  int `json:"damage"`
	Healing int `json:"healing"`
}

type combatTotals struct {
	Round    int                           `json:"round,omitempty"`
	ByMember map[string]*combatMemberStats `json:"by_member,omitempty"`
}

type combatCounter struct {
	Sequence int `json:"sequence"`
	combatTotals
}

const combatCounterKey = "combat_stats_v1"

func recordRoguelikeStats(run *RoguelikeRun, state map[string]any) {
	if roguelikeDecisionPending(state) {
		return
	}
	log, ok := state["log"].([]any)
	if !ok {
		return
	}
	var stats combatCounter
	if previous, found := combatWireMap(run.JourneyPrivate[combatCounterKey]); found {
		if decodeJSONMap(previous, &stats) != nil {
			return
		}
	} else {
		stats.ByMember = map[string]*combatMemberStats{}
		for _, member := range roguelikePartyMembers(run) {
			stats.ByMember[member.CharacterID.String()] = &combatMemberStats{}
		}
	}
	for _, row := range log {
		entry, _ := combatWireMap(row)
		sequence, valid := numberFromJSON(entry["sequence"])
		if !valid || sequence < 1 || entry["events"] != nil {
			stats.ByMember = nil
			continue
		}
		if sequence <= stats.Sequence {
			continue
		}
		if sequence != stats.Sequence+1 {
			stats.ByMember = nil
		}
		stats.Sequence = sequence
		records, _ := entry["records"].([]any)
		for _, value := range records {
			record, _ := combatWireMap(value)
			source, _ := record["sourceActorId"].(string)
			totals := stats.ByMember[source]
			if totals == nil {
				continue
			}
			event, _ := combatWireMap(record["event"])
			if event["type"] != "damage" && event["type"] != "healing" {
				continue
			}
			amount, valid := numberFromJSON(event["amount"])
			if !valid || amount < 0 {
				stats.ByMember = nil
				break
			}
			if event["type"] == "damage" {
				totals.Damage += amount
			} else {
				totals.Healing += amount
			}
		}
	}
	world, _ := combatWireMap(state["world"])
	scene, _ := combatWireMap(world["scene"])
	if round, ok := numberFromJSON(scene["round"]); ok && round > 0 {
		stats.Round = round
	}
	if data, err := mapFromJSON(stats); err == nil {
		// Copy-on-write for the locked command and async receipt cache.
		private := JSONMap{}
		for k, v := range run.JourneyPrivate {
			private[k] = v
		}
		private[combatCounterKey] = data
		run.JourneyPrivate = private
	}
}

func publishRoguelikeStats(run *RoguelikeRun) {
	counter, ok := combatWireMap(run.JourneyPrivate[combatCounterKey])
	if !ok {
		return
	}
	private := JSONMap{}
	for k, v := range run.JourneyPrivate {
		if k != combatCounterKey {
			private[k] = v
		}
	}
	run.JourneyPrivate = private
	if counter["round"] == nil && counter["by_member"] == nil {
		return
	}
	reward := JSONMap{}
	for k, v := range run.LastReward {
		reward[k] = v
	}
	stats := JSONMap{"outcome": "victory"}
	if state, ok := combatWireMap(run.CombatEnvelope["state"]); ok && state["outcome"] == "defeat" {
		stats["outcome"] = "defeat"
	}
	for _, key := range []string{"round", "by_member"} {
		if value := counter[key]; value != nil {
			stats[key] = value
		}
	}
	if name, ok := run.Encounter["monster_name"].(string); ok {
		stats["opponents"] = name
	}
	reward["combat"] = stats
	run.LastReward = reward
}
