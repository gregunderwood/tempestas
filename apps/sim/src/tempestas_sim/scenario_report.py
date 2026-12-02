"""One HTML file per run: readings and relays against sim minutes, events and verdicts marked."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from html import escape
from pathlib import Path

from .expectations import LEADER, STATUS_FAILED, STATUS_PASSED, Judge, Observation
from .scenario import LOCAL_TZ, Scenario, ScenarioEvent
from .world import ROLE_NONE

REPORT_NAME = "report.html"
CHART_WIDTH = 960
PLOT_LEFT = 200
PLOT_RIGHT = 24
LINE_CHART_HEIGHT = 200
LANE_HEIGHT = 26
LANE_BAR_HEIGHT = 14
VERDICT_ROW_HEIGHT = 24
LABEL_CHARACTERS = 30
AXIS_SPACE = 28
SERIES_COLOURS = ("--series-1", "--series-2", "--series-3", "--series-4")
OUTDOOR_SERIES = "outdoor"
SYMBOL_BY_STATUS = {STATUS_PASSED: "✓", STATUS_FAILED: "✗"}
SKIPPED_SYMBOL = "–"
CLOCKS_GO_FORWARD = "clocks go forward"
CLOCKS_GO_BACK = "clocks go back"
OFFLINE_LANE_PREFIX = "offline:"
STALE_LANE_PREFIX = "stale:"
CSS_CLASS_BY_LANE_PREFIX = {STALE_LANE_PREFIX: "stale", OFFLINE_LANE_PREFIX: "offline"}


@dataclass(frozen=True)
class TimeAxis:
    end_minute: float

    @property
    def plot_width(self) -> float:
        return CHART_WIDTH - PLOT_LEFT - PLOT_RIGHT

    def place(self, minute: float) -> float:
        share = minute / self.end_minute if self.end_minute else 0.0
        return PLOT_LEFT + max(0.0, min(1.0, share)) * self.plot_width

    def list_ticks(self) -> list[int]:
        step = max(1, round(self.end_minute / 10))
        return list(range(0, int(self.end_minute) + 1, step))


def write_report(
    out_dir: Path,
    scenario: Scenario,
    observations: list[Observation],
    applied_events: list[tuple[ScenarioEvent, float]],
    judges: list[Judge],
) -> Path:
    axis = TimeAxis(
        max(scenario.duration_minutes, *(observation.minute for observation in observations), 1.0)
    )
    marks = [(event.name, minute) for event, minute in applied_events]
    marks.extend(list_daylight_saving_changes(observations))
    sections = [
        draw_line_chart("Temperature, °C", list_temperature_series(observations), axis, marks),
        draw_line_chart(
            "Greenhouse CO2, ppm",
            {
                "greenhouse": [
                    (observation.minute, observation.co2_ppm) for observation in observations
                ]
            },
            axis,
            marks,
        ),
        draw_lanes(list_lanes(observations), axis, marks),
        draw_verdict_lane(judges, axis),
    ]
    path = out_dir / REPORT_NAME
    path.write_text(build_page(scenario, sections, judges))
    return path


def list_daylight_saving_changes(observations: list[Observation]) -> list[tuple[str, float]]:
    changes = []
    for earlier, later in zip(observations, observations[1:], strict=False):
        earlier_offset = read_local_offset(earlier.sim_time)
        later_offset = read_local_offset(later.sim_time)
        if earlier_offset == later_offset:
            continue
        label = CLOCKS_GO_FORWARD if later_offset > earlier_offset else CLOCKS_GO_BACK
        changes.append((label, later.minute))
    return changes


def read_local_offset(sim_time: str) -> timedelta | None:
    return datetime.fromisoformat(sim_time).astimezone(LOCAL_TZ).utcoffset()


def list_temperature_series(
    observations: list[Observation],
) -> dict[str, list[tuple[float, float]]]:
    if not observations:
        return {}
    wired_zones = sorted(set().union(*(observation.wired_zones for observation in observations)))
    series = {
        zone: [
            (observation.minute, observation.temps_c[zone])
            for observation in observations
            if zone in observation.temps_c
        ]
        for zone in wired_zones
    }
    series[OUTDOOR_SERIES] = [
        (observation.minute, observation.outdoor_c) for observation in observations
    ]
    return series


def list_lanes(observations: list[Observation]) -> dict[str, list[tuple[float, bool]]]:
    lines = sorted(
        {
            (zone, role)
            for observation in observations
            for zone, role in observation.running
            if role != ROLE_NONE
        }
    )
    lanes = {
        f"{zone} {role}": [
            (observation.minute, observation.running.get((zone, role), False))
            for observation in observations
        ]
        for zone, role in lines
    }
    stale_roles = sorted(
        {role for observation in observations for role in observation.stale_roles or ()}
    )
    for role in stale_roles:
        lanes[f"{STALE_LANE_PREFIX} {role}"] = [
            (observation.minute, role in (observation.stale_roles or ()))
            for observation in observations
        ]
    for node in list_nodes_seen_offline(observations):
        lanes[f"{OFFLINE_LANE_PREFIX} {node}"] = [
            (observation.minute, is_shown_offline(observation, node))
            for observation in observations
        ]
    return lanes


def list_nodes_seen_offline(observations: list[Observation]) -> list[str]:
    return sorted(
        {
            node
            for observation in observations
            for node in observation.nodes_by_server.get(LEADER, {})
            if is_shown_offline(observation, node)
        }
    )


def is_shown_offline(observation: Observation, node: str) -> bool:
    sighting = observation.nodes_by_server.get(LEADER, {}).get(node)
    return sighting is not None and not sighting.online


def draw_line_chart(
    title: str,
    series: dict[str, list[tuple[float, float]]],
    axis: TimeAxis,
    marks_by_minute: list[tuple[str, float]],
) -> str:
    values = [value for points in series.values() for _minute, value in points]
    if not values:
        return f"<h2>{escape(title)}</h2><p>No readings.</p>"
    lowest, highest = min(values), max(values)
    margin = max((highest - lowest) * 0.1, 0.5)
    lowest, highest = lowest - margin, highest + margin
    top, bottom = 12.0, LINE_CHART_HEIGHT - AXIS_SPACE

    def place_value(value: float) -> float:
        return bottom - (value - lowest) / (highest - lowest) * (bottom - top)

    marks = [draw_value_grid(lowest, highest, place_value)]
    legend = []
    for index, (name, points) in enumerate(series.items()):
        colour = "--text-secondary" if name == OUTDOOR_SERIES else SERIES_COLOURS[index % 4]
        dash = ' stroke-dasharray="4 4"' if name == OUTDOOR_SERIES else ""
        path = " ".join(
            f"{'M' if position == 0 else 'L'}{axis.place(minute):.1f},{place_value(value):.1f}"
            for position, (minute, value) in enumerate(points)
        )
        marks.append(
            f'<path d="{path}" fill="none" stroke="var({colour})" stroke-width="2"{dash}>'
            f"<title>{escape(name)}</title></path>"
        )
        marks.extend(
            f'<circle cx="{axis.place(minute):.1f}" cy="{place_value(value):.1f}" r="6"'
            f' fill="transparent"><title>{escape(name)} {value:.2f} at {minute:.1f} min</title>'
            "</circle>"
            for minute, value in points
        )
        legend.append(
            f'<span class="key"><i style="background:var({colour})"></i>{escape(name)}</span>'
        )
    marks.extend(draw_event_lines(marks_by_minute, axis, top, bottom))
    marks.append(draw_time_axis(axis, bottom))
    svg = wrap_svg(LINE_CHART_HEIGHT, marks, title)
    return f'<h2>{escape(title)}</h2><div class="legend">{"".join(legend)}</div>{svg}'


def draw_value_grid(lowest: float, highest: float, place_value) -> str:
    step_count = 4
    lines = []
    for step in range(step_count + 1):
        value = lowest + (highest - lowest) * step / step_count
        y_position = place_value(value)
        lines.append(
            f'<line x1="{PLOT_LEFT}" x2="{CHART_WIDTH - PLOT_RIGHT}"'
            f' y1="{y_position:.1f}" y2="{y_position:.1f}" class="grid"/>'
            f'<text x="{PLOT_LEFT - 8}" y="{y_position + 4:.1f}" text-anchor="end">'
            f"{value:.1f}</text>"
        )
    return "".join(lines)


def draw_event_lines(
    marks_by_minute: list[tuple[str, float]], axis: TimeAxis, top: float, bottom: float
) -> list[str]:
    return [
        f'<line x1="{axis.place(minute):.1f}" x2="{axis.place(minute):.1f}" y1="{top}"'
        f' y2="{bottom}" class="event"><title>{escape(label)} at {minute:.1f} min</title>'
        "</line>"
        f'<text x="{axis.place(minute) + 4:.1f}" y="{top + 10}" class="event-label">'
        f"{escape(label)}</text>"
        for label, minute in marks_by_minute
    ]


def draw_time_axis(axis: TimeAxis, baseline: float) -> str:
    ticks = "".join(
        f'<text x="{axis.place(minute):.1f}" y="{baseline + 18}" text-anchor="middle">'
        f"{minute}</text>"
        for minute in axis.list_ticks()
    )
    return (
        f'<line x1="{PLOT_LEFT}" x2="{CHART_WIDTH - PLOT_RIGHT}" y1="{baseline}" y2="{baseline}"'
        f' class="axis"/>{ticks}'
    )


def draw_lanes(
    lanes: dict[str, list[tuple[float, bool]]],
    axis: TimeAxis,
    marks_by_minute: list[tuple[str, float]],
) -> str:
    title = "Relays running, roles the leader called stale, and nodes it showed offline"
    if not lanes:
        return f"<h2>{title}</h2><p>No relays.</p>"
    height = len(lanes) * LANE_HEIGHT + AXIS_SPACE
    marks = []
    for index, (name, states) in enumerate(lanes.items()):
        lane_top = index * LANE_HEIGHT + (LANE_HEIGHT - LANE_BAR_HEIGHT) / 2
        css_class = CSS_CLASS_BY_LANE_PREFIX.get(name.split(" ", 1)[0], "running")
        marks.append(
            f'<text x="{PLOT_LEFT - 8}" y="{lane_top + LANE_BAR_HEIGHT - 3:.1f}"'
            f' text-anchor="end" class="lane-label">{escape(name)}</text>'
        )
        marks.extend(
            f'<rect x="{axis.place(start):.1f}" y="{lane_top:.1f}"'
            f' width="{max(axis.place(end) - axis.place(start), 2):.1f}"'
            f' height="{LANE_BAR_HEIGHT}" rx="4" class="{css_class}">'
            f"<title>{escape(name)} from {start:.1f} to {end:.1f} min</title></rect>"
            for start, end in list_true_spans(states)
        )
    marks.extend(draw_event_lines(marks_by_minute, axis, 0, height - AXIS_SPACE))
    marks.append(draw_time_axis(axis, height - AXIS_SPACE))
    return f"<h2>{title}</h2>{wrap_svg(height, marks, title)}"


def list_true_spans(states: list[tuple[float, bool]]) -> list[tuple[float, float]]:
    spans = []
    span_start = None
    for minute, is_true in states:
        if is_true and span_start is None:
            span_start = minute
        if not is_true and span_start is not None:
            spans.append((span_start, minute))
            span_start = None
    if span_start is not None and states:
        spans.append((span_start, states[-1][0]))
    return spans


def draw_verdict_lane(judges: list[Judge], axis: TimeAxis) -> str:
    """A row per expectation, so verdicts decided at the same minute never hide each other."""
    title = "Where each expectation was decided"
    marks = []
    for number, judge in enumerate(judges, start=1):
        verdict = judge.verdict
        row_middle = (number - 0.5) * VERDICT_ROW_HEIGHT
        marks.append(
            f'<text x="{PLOT_LEFT - 8}" y="{row_middle + 4:.1f}" text-anchor="end"'
            f' class="lane-label">{number}. {escape(shorten(judge.expectation.description))}</text>'
        )
        if verdict.minute is None:
            continue
        x_position = axis.place(verdict.minute)
        symbol = SYMBOL_BY_STATUS.get(verdict.status, SKIPPED_SYMBOL)
        marks.append(
            f'<g class="verdict {verdict.status}">'
            f'<circle cx="{x_position:.1f}" cy="{row_middle:.1f}" r="9"/>'
            f'<text x="{x_position:.1f}" y="{row_middle + 4:.1f}" text-anchor="middle">'
            f"{symbol}</text>"
            f"<title>{number}. {escape(judge.expectation.description)}: {verdict.status},"
            f" {escape(verdict.detail)}</title></g>"
        )
    baseline = len(judges) * VERDICT_ROW_HEIGHT
    marks.append(draw_time_axis(axis, baseline))
    return f"<h2>{title}</h2>{wrap_svg(baseline + AXIS_SPACE, marks, title)}"


def shorten(label: str) -> str:
    if len(label) <= LABEL_CHARACTERS:
        return label
    return label[: LABEL_CHARACTERS - 1] + "…"


def wrap_svg(height: float, marks: list[str], title: str) -> str:
    return (
        f'<svg viewBox="0 0 {CHART_WIDTH} {height:.0f}" role="img" aria-label="{escape(title)}">'
        f"{''.join(marks)}</svg>"
    )


def build_verdict_table(judges: list[Judge]) -> str:
    rows = "".join(
        f'<tr class="{judge.verdict.status}"><td>{number}</td>'
        f"<td>{SYMBOL_BY_STATUS.get(judge.verdict.status, SKIPPED_SYMBOL)}"
        f" {judge.verdict.status}</td>"
        f"<td>{escape(judge.expectation.description)}</td>"
        f"<td>{'' if judge.verdict.minute is None else f'{judge.verdict.minute:.1f}'}</td>"
        f"<td>{escape(judge.verdict.detail)}</td></tr>"
        for number, judge in enumerate(judges, start=1)
    )
    return (
        "<table><thead><tr><th>#</th><th>Verdict</th><th>Expectation</th><th>Minute</th>"
        f"<th>Detail</th></tr></thead><tbody>{rows}</tbody></table>"
    )


def build_page(scenario: Scenario, sections: list[str], judges: list[Judge]) -> str:
    is_failed = any(judge.verdict.status == STATUS_FAILED for judge in judges)
    outcome = "failed" if is_failed else "passed"
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scenario {escape(scenario.name)}</title>
<style>{STYLE}</style></head>
<body><main>
<h1>{escape(scenario.name)} <span class="outcome {outcome}">{outcome}</span></h1>
<p>{escape(scenario.description)}</p>
<p class="meta">Starts {escape(scenario.start.isoformat())}, runs {scenario.duration_minutes:g}
sim minutes. Minutes count from when the environment was up and the scene was set.</p>
{build_verdict_table(judges)}
{"".join(sections)}
</main></body></html>
"""


STYLE = """
:root { color-scheme: light; --surface: #ffffff; --text-primary: #191919;
  --text-secondary: #666666; --grid: #e4e4e4; --series-1: #257de0; --series-2: #f47230;
  --series-3: #00b894; --series-4: #6a4ce2; --good: #008a17; --critical: #d1322f;
  --stale: #f2a600; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { color-scheme: dark;
  --surface: #191919; --text-primary: #efefef; --text-secondary: #9c9c9c; --grid: #333333;
  --series-1: #338ced; --series-2: #e76624; --series-3: #00a888; --series-4: #9887ef;
  --good: #0aac23; --critical: #eb6263; --stale: #d28e05; } }
:root[data-theme="dark"] { color-scheme: dark; --surface: #191919; --text-primary: #efefef;
  --text-secondary: #9c9c9c; --grid: #333333; --series-1: #338ced; --series-2: #e76624;
  --series-3: #00a888; --series-4: #9887ef; --good: #0aac23; --critical: #eb6263;
  --stale: #d28e05; }
body { margin: 0; background: var(--surface); color: var(--text-primary);
  font: 14px/1.4 system-ui, sans-serif; }
main { max-width: 1000px; margin: 0 auto; padding: 16px; }
h2 { font-size: 15px; margin: 24px 0 4px; }
.meta { color: var(--text-secondary); }
svg { width: 100%; height: auto; display: block; }
svg text { fill: var(--text-secondary); font-size: 11px; }
.grid { stroke: var(--grid); }
.axis { stroke: var(--text-secondary); }
.event { stroke: var(--text-primary); stroke-dasharray: 2 3; }
svg .event-label { fill: var(--text-primary); }
.running { fill: var(--series-1); }
.stale { fill: var(--stale); }
.offline { fill: var(--critical); }
.verdict circle { fill: var(--text-secondary); }
.verdict.passed circle { fill: var(--good); }
.verdict.failed circle { fill: var(--critical); }
svg .verdict text { fill: var(--surface); font-weight: 600; }
.legend { display: flex; flex-wrap: wrap; gap: 12px; color: var(--text-secondary); }
.key i { display: inline-block; width: 12px; height: 3px; margin-right: 4px;
  vertical-align: middle; }
table { border-collapse: collapse; width: 100%; display: block; overflow-x: auto; }
th, td { text-align: left; padding: 4px 8px; border-bottom: 1px solid var(--grid); }
tr.failed td:nth-child(2) { color: var(--critical); font-weight: 600; }
tr.passed td:nth-child(2) { color: var(--good); }
.outcome { font-size: 14px; padding: 2px 8px; border-radius: 4px; color: var(--surface); }
.outcome.passed { background: var(--good); }
.outcome.failed { background: var(--critical); }
"""
