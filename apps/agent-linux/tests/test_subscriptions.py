"""What the agent subscribes to: only the topics it has a handler for."""

from __future__ import annotations

from tempestas_agent import contract
from tempestas_agent.__main__ import build_subscriptions

NODE_ID = "elantris"


def subscribed_topics() -> list[str]:
    return [topic for topic, _quality_of_service in build_subscriptions(NODE_ID)]


def test_takes_commands_from_gpio_set():
    assert contract.build_gpio_set_topic(NODE_ID) in subscribed_topics()


def test_does_not_subscribe_to_gpio_sync_which_nothing_publishes():
    assert f"{contract.build_node_root(NODE_ID)}/gpio/sync" not in subscribed_topics()
