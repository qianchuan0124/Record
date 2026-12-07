#!/usr/bin/env python3
"""Reset the dev ledger business tables and generate a deterministic demo dataset.

The script refuses to run unless the database path is the dev database. It keeps
categories, banks, app settings, and sync configuration; only business tables
are replaced.
"""
from __future__ import annotations

import datetime as dt
import json
import random
import sqlite3
from pathlib import Path

DEFAULT_DB = Path.home() / "Library/Application Support/记账清单-dev/records.db"
DEFAULT_CATEGORY = Path.home() / "Library/Application Support/记账清单-dev/category-custom.json"
TODAY = dt.date(2026, 12, 7)
RNG = random.Random(20261207)


def ms(day: dt.date) -> int:
    return int(dt.datetime.combine(day, dt.time(0, 0)).timestamp() * 1000)


def load_categories(path: Path) -> dict[str, list[str]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    result: dict[str, list[str]] = {}
    for parent in data:
        result[str(parent.get("label") or parent.get("value"))] = [
            str(child.get("label") or child.get("value"))
            for child in parent.get("children", [])
            if child.get("label") or child.get("value")
        ]
    return result


def pick(categories: dict[str, list[str]], parent: str, fallback: str) -> tuple[str, str]:
    children = categories.get(parent) or []
    return parent, (RNG.choice(children) if children else fallback)


def add_record(rows, day, amount, parent, child, remark, count_budget=1, kind="支出"):
    rows.append((round(abs(float(amount)), 2), kind, ms(day), parent, child, remark, 0, count_budget))


def build_records(categories: dict[str, list[str]]) -> list[tuple]:
    rows: list[tuple] = []
    d = dt.date(2025, 1, 1)
    while d <= TODAY:
        weekday = d.weekday()
        monthly = d.day

        # Food: daily breakfast/lunch/dinner with a little variation.
        for hour, parent in ((8, "早餐"), (12, "中餐"), (19, "晚餐")):
            if RNG.random() < 0.93:
                parent_name, child = pick(categories, "餐饮", parent)
                add_record(rows, d, RNG.uniform(8, 68), parent_name, child, RNG.choice(["公司附近", "食堂", "外卖", "自己做", "和朋友"]))
        if RNG.random() < 0.32:
            parent_name, child = pick(categories, "餐饮", "买菜")
            add_record(rows, d, RNG.uniform(30, 180), parent_name, child, "周末采购" if weekday >= 5 else "下班买菜")
        if RNG.random() < 0.25:
            parent_name, child = pick(categories, "餐饮", "水果")
            add_record(rows, d, RNG.uniform(12, 70), parent_name, child, "水果")
        if RNG.random() < 0.22:
            parent_name, child = pick(categories, "餐饮", "下午茶")
            add_record(rows, d, RNG.uniform(10, 42), parent_name, child, "下午茶")

        # Transport.
        if weekday < 5:
            parent_name, child = pick(categories, "交通", "公交地铁")
            add_record(rows, d, RNG.uniform(3, 9), parent_name, child, "通勤")
        if RNG.random() < 0.24:
            parent_name, child = pick(categories, "交通", "打车")
            add_record(rows, d, RNG.uniform(18, 72), parent_name, child, RNG.choice(["加班回家", "赶时间", "和朋友分开"]))
        if RNG.random() < 0.08:
            parent_name, child = pick(categories, "交通", "共享单车")
            add_record(rows, d, RNG.uniform(1.5, 4), parent_name, child, "最后一公里")

        # Shopping / home / entertainment / study / medical / express.
        if RNG.random() < 0.18:
            parent_name, child = pick(categories, "购物", "日用品")
            add_record(rows, d, RNG.uniform(20, 180), parent_name, child, RNG.choice(["洗衣液", "纸巾", "厨房用品", "清洁用品"]))
        if RNG.random() < 0.05:
            parent_name, child = pick(categories, "购物", "衣帽鞋包")
            add_record(rows, d, RNG.uniform(100, 520), parent_name, child, "换季")
        if RNG.random() < 0.035:
            parent_name, child = pick(categories, "购物", "数码")
            add_record(rows, d, RNG.uniform(100, 1200), parent_name, child, "数码配件")
        if d.day == 1:
            add_record(rows, d, 3500, "居家", "房租", "本月房租")
        if d.day == 5:
            add_record(rows, d, 100, "居家", "话费", "手机套餐")
        if d.day == 10:
            add_record(rows, d, RNG.uniform(90, 260), "居家", "电费", "本月电费")
        if d.day == 12:
            add_record(rows, d, RNG.uniform(30, 80), "居家", "水费", "本月水费")
        if RNG.random() < 0.12:
            parent_name, child = pick(categories, "居家", "维修")
            add_record(rows, d, RNG.uniform(50, 320), parent_name, child, "家里维修")
        if RNG.random() < 0.08:
            parent_name, child = pick(categories, "娱乐", "电影")
            add_record(rows, d, RNG.uniform(35, 90), parent_name, child, "周末电影")
        if RNG.random() < 0.06:
            parent_name, child = pick(categories, "娱乐", "游戏")
            add_record(rows, d, RNG.uniform(30, 180), parent_name, child, "游戏充值")
        if RNG.random() < 0.05:
            parent_name, child = pick(categories, "学习", "书籍")
            add_record(rows, d, RNG.uniform(30, 120), parent_name, child, "买书")
        if RNG.random() < 0.025:
            parent_name, child = pick(categories, "学习", "网课")
            add_record(rows, d, RNG.uniform(99, 499), parent_name, child, "课程")
        if RNG.random() < 0.045:
            parent_name, child = pick(categories, "人情", "请客")
            add_record(rows, d, RNG.uniform(80, 420), parent_name, child, "朋友聚餐")
        if RNG.random() < 0.025:
            parent_name, child = pick(categories, "人情", "送礼")
            add_record(rows, d, RNG.uniform(100, 500), parent_name, child, "礼物")
        if RNG.random() < 0.02:
            parent_name, child = pick(categories, "医疗", "药品")
            add_record(rows, d, RNG.uniform(20, 160), parent_name, child, "常备药")
        if RNG.random() < 0.05:
            parent_name, child = pick(categories, "快递", "邮寄快递")
            add_record(rows, d, RNG.uniform(8, 35), parent_name, child, "寄件")
        if RNG.random() < 0.015:
            add_record(rows, d, RNG.uniform(200, 800), "其他", "旅游", "周边游", 0)
        if RNG.random() < 0.02:
            add_record(rows, d, RNG.uniform(100, 500), "其他", "办事", "打印/证件", 0)

        # Occasional income records in addition to payroll.
        if RNG.random() < 0.022:
            add_record(rows, d, RNG.uniform(50, 300), "人情", "发红包", "收到红包", 1, "收入")
        if RNG.random() < 0.012:
            add_record(rows, d, RNG.uniform(100, 900), "其他", "办事", "报销到账", 1, "收入")

        d += dt.timedelta(days=1)
    return rows


def build_payroll():
    salaries = []
    d = dt.date(2025, 1, 10)
    while d <= TODAY:
        base = RNG.randrange(20000, 24501, 100)
        overtime = RNG.randrange(0, 1601, 100)
        one_time = 0
        social = RNG.randrange(3200, 3901, 50)
        gross = base + overtime + one_time
        tax_rate = 10 if gross < 30000 else 20
        tax = round(max(0, gross - social - 5000) * (0.1 if tax_rate == 10 else 0.2), 2)
        net = round(gross - social - tax, 2)
        salaries.append((ms(d), base, overtime, one_time, social, tax, tax_rate, net, 0))
        month = d.month + 1
        year = d.year
        if month == 13:
            month = 1
            year += 1
        d = dt.date(year, month, 10)
    # Current-month payroll is already credited on the 5th in the demo data.
    base = 23800
    overtime = 600
    social = 3720
    tax = round((base + overtime - social - 5000) * 0.1, 2)
    salaries.append((ms(dt.date(2026, 12, 5)), base, overtime, 0, social, tax, 10,
                     round(base + overtime - social - tax, 2), 0))
    bonuses = [
        (ms(dt.date(2025, 12, 20)), 30000, 3000, 10, 27000),
        (ms(dt.date(2026, 2, 10)), 20000, 2000, 10, 18000),
    ]
    budgets = [
        ("餐饮", 2000), ("交通", 500), ("购物", 1800), ("居家", 4000),
        ("人情", 800), ("娱乐", 600), ("学习", 500),
    ]
    deposits = [
        (1, "c:1", ms(dt.date(2025, 3, 1)), 50000, 1, 1.8, 900, 0),
        (2, "c:2", ms(dt.date(2025, 6, 15)), 100000, 2, 2.2, 4400, 1),
        (1, "c:1", ms(dt.date(2026, 1, 10)), 80000, 1, 1.9, 1520, 2),
    ]
    return salaries, bonuses, budgets, deposits


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--categories", type=Path, default=DEFAULT_CATEGORY)
    args = parser.parse_args()
    db_path = args.db.expanduser().resolve()
    if "-dev" not in str(db_path):
        raise SystemExit(f"refusing to reset non-dev database: {db_path}")
    categories = load_categories(args.categories)
    rows = build_records(categories)
    salaries, bonuses, budgets, deposits = build_payroll()
    conn = sqlite3.connect(db_path)
    try:
        with conn:
            conn.executescript(
                """
                DELETE FROM record;
                DELETE FROM salary_record;
                DELETE FROM annual_bonus;
                DELETE FROM budget_item;
                DELETE FROM deposit_record;
                """
            )
            conn.executemany(
                "INSERT INTO record (amount, type, date, category, subCategory, remark, isDeleted, countInBudget) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                rows,
            )
            conn.executemany(
                "INSERT INTO salary_record (date, baseSalary, overtimePay, oneTimeBonus, socialInsurance, tax, taxRate, netPay, taxManual) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                salaries,
            )
            conn.executemany(
                "INSERT INTO annual_bonus (date, bonus, tax, taxRate, netPay) VALUES (?, ?, ?, ?, ?)",
                bonuses,
            )
            conn.executemany(
                "INSERT INTO budget_item (name, amount) VALUES (?, ?)",
                budgets,
            )
            conn.executemany(
                "INSERT INTO deposit_record (bankId, bankKey, startDate, amount, years, rate, interest, sortOrder) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                deposits,
            )
        banks = conn.execute(
            "SELECT id, name FROM deposit_bank WHERE COALESCE(isDeleted, 0) = 0 ORDER BY sortOrder, id"
        ).fetchall()
    finally:
        conn.close()
    print(f"seeded {db_path}: records={len(rows)} salaries={len(salaries)} bonuses={len(bonuses)} budgets={len(budgets)} deposits={len(deposits)}")


if __name__ == "__main__":
    main()
