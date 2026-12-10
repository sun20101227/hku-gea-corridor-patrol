"""Operator messages: an in-app list plus an optional group-chat bot webhook.

A message is kept in memory (shown on the web console) and, when a webhook URL
is configured, POSTed in the background. The body is chosen from the URL so the
common Chinese group bots work out of the box:

* WeCom (qyapi.weixin.qq.com) / DingTalk (oapi.dingtalk.com): {"msgtype": "text", ...}
* Feishu / Lark (open.feishu.cn, open.larksuite.com):          {"msg_type": "text", ...}
* anything else: a plain JSON object with ``text`` and the message fields.
"""
from __future__ import annotations

import json
import logging
import threading
import time
import urllib.request
from collections import deque
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

logger = logging.getLogger(__name__)


def webhook_body(url: str, text: str, payload: dict[str, Any]) -> dict[str, Any]:
    host = (urlparse(url).hostname or "").lower()
    if host.endswith("qyapi.weixin.qq.com") or host.endswith("oapi.dingtalk.com"):
        return {"msgtype": "text", "text": {"content": text}}
    if host.endswith("feishu.cn") or host.endswith("larksuite.com"):
        return {"msg_type": "text", "content": {"text": text}}
    return {"text": text, **payload}


class Notifier:
    def __init__(self, maxlen: int = 50) -> None:
        self._items: deque[dict[str, Any]] = deque(maxlen=maxlen)
        self._lock = threading.Lock()
        self._seq = 0
        self.webhook_url: str = ""
        self.last_webhook_error: str | None = None

    def send(self, kind: str, text_zh: str, text_en: str, **extra: Any) -> dict[str, Any]:
        with self._lock:
            self._seq += 1
            msg = {
                "id": self._seq,
                "at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "kind": kind,
                "text_zh": text_zh,
                "text_en": text_en,
                **extra,
            }
            self._items.append(msg)
            url = self.webhook_url
        logger.info("Notify [%s] %s", kind, text_zh)
        if url:
            threading.Thread(target=self._post, args=(url, msg), name="sentinel-webhook", daemon=True).start()
        return msg

    def _post(self, url: str, msg: dict[str, Any]) -> None:
        text = f"【楼道巡查】{msg['text_zh']}"
        body = json.dumps(webhook_body(url, text, msg), ensure_ascii=False).encode("utf-8")
        req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
        for attempt in range(2):
            try:
                with urllib.request.urlopen(req, timeout=6) as resp:  # noqa: S310 - operator-configured URL
                    resp.read(2048)
                self.last_webhook_error = None
                return
            except Exception as exc:  # noqa: BLE001 - a dead bot must never hurt the patrol
                self.last_webhook_error = str(exc)
                time.sleep(2.0 * (attempt + 1))
        logger.warning("Webhook %s failed: %s", urlparse(url).hostname, self.last_webhook_error)

    def recent(self, n: int = 20) -> list[dict[str, Any]]:
        with self._lock:
            return list(self._items)[-n:][::-1]
