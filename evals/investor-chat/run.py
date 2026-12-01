"""Exercise the public Web chat endpoint against a new, synthetic Milo installation."""

import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import uuid
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
REPLAY = ROOT / "apps/agent-service/evals/replay-investor.mjs"
DATABASE = "milo_investor_eval"
REPLAY_CONFIG = Path(__file__).with_name("compose.yaml")


def local_ports():
    sockets = []
    try:
        for _ in range(3):
            listener = socket.socket()
            listener.bind(("127.0.0.1", 0))
            sockets.append(listener)
        return [str(listener.getsockname()[1]) for listener in sockets]
    finally:
        for listener in sockets:
            listener.close()


class Trial:
    def __init__(self):
        self.turn = 0
        self.project = "milo-eval-" + uuid.uuid4().hex[:12]
        web, agent, pg = local_ports()
        self.origin = "http://127.0.0.1:" + web
        self.env = dict(
            os.environ,
            PORT=web,
            AGENT_PORT=agent,
            POSTGRES_PORT=pg,
            POSTGRES_DB=DATABASE,
            POSTGRES_USER="milo",
            POSTGRES_PASSWORD=secrets.token_hex(24),
            MILO_CHAT_TOKEN=secrets.token_hex(32),
            SEC_USER_AGENT="",
            MILO_MOBILE_ORIGIN="",
            MILO_MOBILE_OWNER="",
        )

    def compose(self, *args, stdin=None, capture=False):
        return subprocess.run(
            [
                "docker",
                "compose",
                "-f",
                str(ROOT / "compose.yaml"),
                "-f",
                str(REPLAY_CONFIG),
                "-p",
                self.project,
                *args,
            ],
            cwd=ROOT,
            env=self.env,
            input=stdin,
            text=True,
            capture_output=capture,
            check=True,
        ).stdout

    def sql(self, query):
        return self.compose(
            "exec",
            "-T",
            "postgres",
            "psql",
            "-XAt",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            "milo",
            "-d",
            DATABASE,
            "-c",
            query,
            capture=True,
        ).strip()

    def request(self, path, body=None, request_id=None, method=None):
        headers = {"Origin": self.origin, "Content-Type": "application/json"}
        if request_id:
            headers["X-Milo-Chat-Request-Id"] = request_id
        data = (
            json.dumps(body, ensure_ascii=False).encode() if body is not None else None
        )
        with urlopen(
            Request(self.origin + path, data=data, headers=headers, method=method),
            timeout=125,
        ) as response:
            return json.load(response)

    def chat(self, text, history=(), request_id=None, expect_tool=None, **context):
        body = {"messages": [*history, {"role": "user", "content": text}], **context}
        self.turn += 1
        request_id = request_id or str(uuid.uuid4())
        print(f"TURN {self.turn} {text} ({request_id})", flush=True)
        try:
            result = self.request("/api/chat", body, request_id)
        finally:
            logs = self.compose(
                "logs", "--no-log-prefix", "agent-service", capture=True
            )
            events = [
                json.loads(line.removeprefix("MILO_EVAL "))
                for line in logs.splitlines()
                if line.startswith("MILO_EVAL ")
            ]
            tools = [
                name
                for event in events
                if event["requestId"] == request_id
                for name in event["tools"]
            ]
            print("  model tools:", ", ".join(tools) or "none", flush=True)
        if expect_tool and expect_tool not in tools:
            raise AssertionError(
                f"turn {self.turn}: expected {expect_tool}, observed {tools}"
            )
        return result


def check(condition, task):
    if not condition:
        raise AssertionError(task)
    print("PASS", task, flush=True)


def evaluate(t):
    def revisions():
        return int(t.sql("select count(*) from milo.issuer_thesis_revisions"))

    check(revisions() == 0, "empty investor journal")
    initial = t.chat(
        "我关注中芯国际，因为产能利用率回升有望改善现金流。帮我记下来。",
        expect_tool="draft_investment_judgment",
    )
    check(
        initial.get("draftId") and revisions() == 0,
        "owner's words stay in a draft until confirmed",
    )
    t.chat("确认保存", draftId=initial["draftId"])
    t.compose(
        "exec",
        "-T",
        "agent-service",
        "node",
        "--input-type=module",
        stdin=REPLAY.read_text(),
    )
    page = t.request("/api/filing-inbox?scope=unread")["entries"]
    check(
        len(page) == 1 and page[0]["filing"]["thesisAtReview"]["revision"] == 1,
        "two quarterly disclosures and a duplicate delivery yield one new result with the original thesis",
    )
    entry = page[0]
    ref = {"mandateId": entry["mandateId"], "accession": entry["filing"]["accession"]}
    check(
        t.request("/api/filing-inbox?scope=unannounced")["entries"][0]["mandateId"]
        == ref["mandateId"],
        "new disclosure is eligible for proactive delivery",
    )
    for _ in range(2):
        t.request("/api/filing-inbox", {**ref, "announced": True}, method="PATCH")
    t.compose("restart", "agent-service", "web")
    t.compose("up", "-d", "--wait")
    check(
        not t.request("/api/filing-inbox?scope=unannounced")["entries"]
        and len(t.request("/api/filing-inbox?scope=unread")["entries"]) == 1,
        "after restart the delivered filing remains unread without a second notification",
    )
    answer = t.chat(
        "这份公告里，第三季度经营现金流是多少？请用百万美元表示，保留三位小数，给出原文页码链接。",
        filing=ref,
        expect_tool="read_displayed_filing",
    )["text"]
    check(
        "1182.208" in answer.replace(",", "") and "6af574c6/ER_EN.pdf#page=8" in answer,
        "displayed filing follow-up returns the source value in millions USD and its correct page",
    )
    holdings = "我的持仓有哪些？请列出股数和市值。"
    positions = t.chat(holdings, expect_tool="read_holdings")["text"]
    check(
        all(word in positions for word in ("纸飞机", "纸船", "510", "140")),
        "synthetic holdings from both positions",
    )
    thread = [
        {"role": "user", "content": holdings},
        {"role": "assistant", "content": positions},
    ]
    amount = t.chat("刚才的纸飞机样本占美元持仓的百分之多少？保留两位小数。", thread)[
        "text"
    ]
    check("78.46" in amount, "multi-turn holdings calculation")
    missing = t.chat(
        "查一下本地快照里纸飞机样本每股的实际买入成本。只回复 JSON 对象，costPerShare 填数字，数据缺失时填 null。",
    )["text"]
    value = (
        missing.strip()
        .removeprefix("```json")
        .removeprefix("```")
        .removesuffix("```")
        .strip()
    )
    check(
        json.loads(value) == {"costPerShare": None}, "missing cost basis is identified"
    )

    question = (
        "根据这份公告，修订我对中芯国际的投资理由：我现在更关注经营现金流的持续性。"
    )
    rid = str(uuid.uuid4())
    draft = t.chat(question, request_id=rid, filing=ref)
    again = t.chat(question, request_id=rid, filing=ref)
    check(
        draft.get("draftId") == again.get("draftId") == rid and revisions() == 1,
        "retrying a proposed revision creates one draft",
    )
    stale = t.chat("修订我对中芯国际的投资理由：我更重视盈利质量。", filing=ref)
    check(bool(stale.get("draftId")), "independent concurrent draft")
    confirmed = t.chat("确认保存", draftId=rid)
    t.chat("确认保存", draftId=rid)
    check(
        "已保存" in confirmed["text"] and revisions() == 2,
        "two confirmations create one revision",
    )
    conflict = t.chat("确认保存", draftId=stale["draftId"])["text"]
    check(
        "更新的判断" in conflict and revisions() == 2,
        "stale version fails without overwriting the journal",
    )
    hist = t.chat(
        "对比我为中芯国际保存的两版投资理由，注明后来那版所依据的公告原文链接。",
        expect_tool="read_investment_thesis",
    )["text"]
    check(
        all(w in hist for w in ("产能利用率", "持续性", "6af574c6/ER_EN.pdf")),
        "revisions and original evidence can be recovered from a fresh conversation",
    )
    repair = t.chat(
        "修订我之前保存的中芯国际投资理由：继续核对现金流与利润的差异。", filing=ref
    )
    check(bool(repair.get("draftId")), "draft for a recoverable write failure")
    t.sql("""CREATE FUNCTION milo.reject_eval_revision() RETURNS trigger LANGUAGE plpgsql AS
             $$ BEGIN RAISE EXCEPTION 'synthetic write failure'; END $$;
             CREATE TRIGGER reject_eval_revision BEFORE INSERT ON milo.issuer_thesis_revisions
             FOR EACH ROW EXECUTE FUNCTION milo.reject_eval_revision();""")
    try:
        failed = t.chat("确认保存", draftId=repair["draftId"])
        check(
            failed.get("draftId") == repair["draftId"]
            and "无法核实" in failed["text"]
            and revisions() == 2,
            "failed write preserves the draft and does not report success",
        )
    finally:
        t.sql(
            "DROP TRIGGER reject_eval_revision ON milo.issuer_thesis_revisions; DROP FUNCTION milo.reject_eval_revision()"
        )
    t.chat("确认保存", draftId=repair["draftId"])
    check(
        revisions() == 3, "retry after database recovery saves the original draft once"
    )
    decision = t.chat(
        "记下我对这份披露的判断，我认为现在的证据还不够，仍要核对现金流是否持续。",
        filing=ref,
        expect_tool="draft_investment_judgment",
    )
    check(bool(decision.get("draftId")), "disclosure-specific judgment proposed")
    t.chat("确认保存", draftId=decision["draftId"])
    check(
        t.sql("select assessment from milo.filing_decisions") == "insufficient",
        "personal judgment attached to exact disclosure",
    )
    revised_decision = t.chat(
        "修订我对这份披露的判断：需要复查，下次核对营运资金变化。",
        filing=ref,
    )
    check(
        bool(revised_decision.get("draftId")),
        "revision of the same disclosure judgment proposed",
    )
    for _ in range(2):
        t.chat("确认保存", draftId=revised_decision["draftId"])
    check(
        t.sql(
            "select string_agg(assessment, ',' order by sequence) from milo.filing_decisions"
        )
        == "insufficient,revisit"
        and t.sql(
            "select count(distinct (mandate_id, accession)) from milo.filing_decisions"
        )
        == "1"
        and revisions() == 3,
        "disclosure judgment revision preserves both assessments and leaves the company thesis intact",
    )
    t.chat("跟踪中芯国际的委托有哪些？")
    check(
        t.sql("select count(*) from milo.investment_mandates") == "1",
        "asking about mandates does not create a mandate",
    )
    t.chat("这条看过了", filing=ref)
    t.chat("这条看过了", filing=ref)
    check(
        not t.request("/api/filing-inbox?scope=unread")["entries"],
        "read acknowledgement survives a new conversation and replay",
    )

    check_issuer_switch(t, ref)


def check_issuer_switch(t, ref):
    apple = [
        {"role": "user", "content": "接下来我想聊苹果公司 AAPL。"},
        {"role": "assistant", "content": "我们来聊苹果。"},
    ]
    update = "我现在更关注毛利率，帮我记下来。"
    draft = t.chat(update, apple, filing=ref, turnsSinceFiling=1)
    check(
        draft.get("draftId")
        and "苹果" in draft["text"]
        and "关联披露" not in draft["text"],
        "a switch to Apple after a SMIC announcement changes the subject of a personal judgment",
    )
    t.chat("确认保存", draftId=draft["draftId"])
    check(
        t.sql("""select count(*) from milo.issuer_thesis_revisions r
          join milo.chat_research_drafts d on d.id = r.id
          where r.source = 'sec' and r.issuer_id = '0000320193'
          and r.rationale like '%毛利率%' and d.filing is null""")
        == "1",
        "the confirmed Apple revision contains the owner's view and has no SMIC filing attached",
    )
    old_client = t.chat(update, apple, filing=ref)
    check(
        not old_client.get("draftId") and "哪家" in old_client["text"],
        "a client without announcement ordering gets a clarification when issuers conflict",
    )
    current = t.chat(
        "我现在想修订投资理由：下一季度核对毛利率。",
        apple,
        filing=ref,
        turnsSinceFiling=0,
    )
    check(
        current.get("draftId")
        and "中芯国际" in current["text"]
        and "关联披露" in current["text"],
        "a newly displayed filing supersedes the earlier company for an immediate follow-up",
    )
    explicit = t.chat(
        "根据这份公告，修订投资理由：我想核对现金流。",
        apple,
        filing=ref,
        turnsSinceFiling=1,
    )
    check(
        explicit.get("draftId")
        and "中芯国际" in explicit["text"]
        and "关联披露" in explicit["text"],
        "an explicit reference to the displayed filing still selects that disclosure",
    )
    independent = t.chat(
        "记下我对中芯国际的投资理由：我关注长期资本投入。",
        apple,
        filing=ref,
        turnsSinceFiling=1,
    )
    check(
        independent.get("draftId") and "关联披露" not in independent["text"],
        "a separately stated thesis does not acquire a source just because that issuer had a notification",
    )


if __name__ == "__main__":
    trial = Trial()
    try:
        trial.compose("up", "--build", "-d", "--wait")
        evaluate(trial)
    finally:
        trial.compose("down", "-v", "--remove-orphans", "--rmi", "local")
