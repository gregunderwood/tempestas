"""Which nodes a site runs, so a scenario can name one by its slug or by the role it wires."""

from __future__ import annotations

from dataclasses import dataclass

from .environment_plan import EnvironmentPlan
from .scenario import NODE_BY_ROLE_PATTERN, Scenario, ScenarioError, list_named_nodes


@dataclass(frozen=True)
class SiteNodes:
    node_ids: frozenset[str]
    node_ids_by_line: dict[tuple[str, str], frozenset[str]]

    @classmethod
    def from_plan(cls, plan: EnvironmentPlan) -> SiteNodes:
        return cls.from_lines(
            [agent.node_id for agent in plan.agents],
            [(fixture.zone, fixture.role, fixture.node_id) for fixture in plan.fixtures],
        )

    @classmethod
    def from_world(cls, node_ids: list[str], world: dict) -> SiteNodes:
        return cls.from_lines(
            node_ids, [(line["zone"], line["role"], line["node_id"]) for line in world["lines"]]
        )

    @classmethod
    def from_lines(cls, node_ids: list[str], lines: list[tuple[str, str, str]]) -> SiteNodes:
        node_ids_by_line: dict[tuple[str, str], set[str]] = {}
        for zone, role, node_id in lines:
            node_ids_by_line.setdefault((zone, role), set()).add(node_id)
        return cls(
            frozenset(node_ids),
            {line: frozenset(owners) for line, owners in node_ids_by_line.items()},
        )

    def resolve(self, selector: str) -> str:
        by_role = NODE_BY_ROLE_PATTERN.match(selector)
        if by_role is None:
            if selector not in self.node_ids:
                raise ScenarioError(
                    f"this site has no node {selector!r}; it has {sorted(self.node_ids)}"
                )
            return selector
        owners = self.node_ids_by_line.get((by_role["zone"], by_role["role"]), frozenset())
        if len(owners) != 1:
            wired = "no node" if not owners else f"{len(owners)} nodes, {sorted(owners)}"
            raise ScenarioError(
                f"{selector!r} must name one node, and this site has {wired} wiring it"
            )
        return next(iter(owners))


def resolve_named_nodes(scenario: Scenario, site: SiteNodes) -> dict[str, str]:
    return {selector: site.resolve(selector) for selector in sorted(list_named_nodes(scenario))}
