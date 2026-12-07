"""Read-only CLI utility to inspect registered users, guest IDs, messages, and token usage."""

import argparse
import sqlite3
from pathlib import Path

DEFAULT_DB_PATH = Path(__file__).resolve().parents[2] / "data" / "scholarsmate.db"


def _connect_readonly(db_path: Path) -> sqlite3.Connection:
    if not db_path.exists():
        raise FileNotFoundError(f"Database not found at: {db_path}")
    conn = sqlite3.connect(f"file:{db_path.as_posix()}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def _print_users(conn: sqlite3.Connection, include_empty_guests: bool) -> None:
    having_clause = "" if include_empty_guests else "HAVING u.is_guest = 0 OR sessions > 0 OR messages > 0 OR docs > 0"
    rows = conn.execute(
        f"""
        SELECT
            u.id,
            u.email,
            u.name,
            u.is_guest,
            u.created_at,
            COUNT(DISTINCT s.id) AS sessions,
            COUNT(DISTINCT m.id) AS messages,
            COUNT(DISTINCT d.id) AS docs
        FROM users u
        LEFT JOIN chat_sessions s ON s.user_id = u.id
        LEFT JOIN chat_messages m ON m.session_id = s.id
        LEFT JOIN user_documents d ON d.user_id = u.id
        GROUP BY u.id
        {having_clause}
        ORDER BY u.created_at DESC
        """
    ).fetchall()

    label = "all" if include_empty_guests else "registered + active guests"
    print(f"\n=== Users & Guests ({len(rows)} shown — {label}) ===")
    if not rows:
        print("  (none)")
        return
    for r in rows:
        kind = "GUEST" if r["is_guest"] else "USER"
        identity = r["email"] or r["name"] or "(unnamed)"
        print(
            f"  [{kind}] {r['id']} | {identity} | "
            f"sessions={r['sessions']} msgs={r['messages']} docs={r['docs']} | "
            f"created={r['created_at']}"
        )


def _print_recent_messages(conn: sqlite3.Connection, limit: int, user_filter: str | None) -> None:
    params: list[object] = []
    where_extra = ""
    if user_filter:
        where_extra = "AND (u.id = ? OR u.email = ?)"
        params.extend([user_filter, user_filter])
    params.append(limit)

    rows = conn.execute(
        f"""
        SELECT
            m.timestamp,
            COALESCE(u.email, 'guest:' || substr(u.id, 1, 8), 'anonymous') AS actor,
            s.title AS chat_title,
            m.model_name,
            m.text
        FROM chat_messages m
        JOIN chat_sessions s ON s.id = m.session_id
        LEFT JOIN users u ON u.id = s.user_id
        WHERE m.sender = 'user' {where_extra}
        ORDER BY m.timestamp DESC
        LIMIT ?
        """,
        params,
    ).fetchall()

    print(f"\n=== Recent User Prompts (up to {limit}) ===")
    if not rows:
        print("  (none)")
        return
    for r in rows:
        preview = " ".join((r["text"] or "").split())
        if len(preview) > 120:
            preview = preview[:117] + "..."
        model = r["model_name"] or "-"
        print(f"  [{r['timestamp']}] {r['actor']} ({model}) | {r['chat_title']}: {preview}")


def _print_token_usage(conn: sqlite3.Connection, limit: int) -> None:
    rows = conn.execute(
        """
        SELECT usage_date, user_identifier, tokens_used
        FROM daily_token_usage
        ORDER BY usage_date DESC, tokens_used DESC
        LIMIT ?
        """,
        (limit,),
    ).fetchall()

    print(f"\n=== Daily Token Usage (top {limit}) ===")
    if not rows:
        print("  (none)")
        return
    for r in rows:
        print(f"  {r['usage_date']} | {r['user_identifier']} | {r['tokens_used']:,} tokens")


def main() -> None:
    parser = argparse.ArgumentParser(description="Inspect ScholarsMate database activity (read-only).")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB_PATH, help="Path to scholarsmate.db")
    parser.add_argument("--user", type=str, default=None, help="Filter recent prompts by user ID or email")
    parser.add_argument("--limit", type=int, default=30, help="Max recent prompts/usage rows to display")
    parser.add_argument("--all", action="store_true", help="Include empty guest accounts with 0 sessions/docs")
    args = parser.parse_args()

    with _connect_readonly(args.db) as conn:
        _print_users(conn, include_empty_guests=args.all)
        _print_recent_messages(conn, limit=args.limit, user_filter=args.user)
        _print_token_usage(conn, limit=args.limit)


if __name__ == "__main__":
    main()
