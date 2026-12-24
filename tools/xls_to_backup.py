#!/usr/bin/env python3
"""Turn yearly "grain expense / grain sales" workbooks into a Farm Pro backup file.

    python3 -I tools/xls_to_backup.py OUT.json.gz BOOK_2025.XLS BOOK_2026.XLS [--fields "Name,Name"]

Needs LibreOffice (to read old .XLS files) and openpyxl. Load the result in Farm Pro with
"Load history or backup file". The output holds farm financials: do not commit it.
"""
import argparse
import datetime
import gzip
import hashlib
import json
import pathlib
import re
import subprocess
import sys
import tempfile

import openpyxl

MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]
CROPS = [("barley", "Barley"), ("canola", "Canola"), ("lentil", "Lentils"), ("lintil", "Lentils"),
         ("oat", "Oats"), ("pea", "Peas"), ("wheat", "Wheat")]

# First match wins.
RULES = [
    (r"\bgerm|\bvigou?r|clean", "Cleaning & testing"),
    (r"bait|gopher", "Pest control"),
    (r"teraxxa|terexxa|rancona|sombrero|apron|seed treat", "Seed treatment"),
    (r"truck|freight|hauling", "Trucking"),
    (r"\brent\b", "Land rent"),
    (r"spraying|spreading|custom|agronomy", "Custom work"),
    (r"\bfees?\b|levy|alberta canola", "Fees & levies"),
    (r"urea|\b\d\d-\d+-\d|bio-?sul|crystal green|agtiv|granular|fertili|phosph|sulph", "Fertilizer"),
    (r"chemical|\bedge\b|\bselect\b|smoke \d|glyphosate|\ba ?m ?s\b|herbicide|fungicide", "Chemical"),
    (r"extractor|auger|\bbins?\b|hopper", "Equipment & storage"),
    (r"bags?\b|fastener|twine", "Supplies"),
    (r"crop inputs", "Crop inputs (mixed invoice)"),
]


def text(v):
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    s = re.sub(r"\s+", " ", str(v)).strip()
    return "" if s.startswith("#") else s


def number(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def money(v):
    n = number(v)
    return round(n, 2) if n else None


def date(year, month, day, where, warnings):
    name = text(month).lower()[:3]
    if name in MONTHS:
        try:
            return datetime.date(year, MONTHS.index(name) + 1, int(day)).isoformat()
        except (ValueError, TypeError):
            pass
    warnings.append(f"{where}: date not understood ({month!r} {day!r})")
    return ""


def crops_in(*parts):
    words = " ".join(parts).lower()
    found = []
    for needle, crop in CROPS:
        if re.search(r"\b" + needle, words) and crop not in found:
            found.append(crop)
    return found


def category(item, tags, unit, qty, total):
    low = item.lower()
    for pattern, name in RULES:
        if re.search(pattern, low):
            return name
    tag_low = [t.lower() for t in tags]
    if "feed" in tag_low:
        return "Feed"
    if "cleaning" in tag_low:
        return "Cleaning & testing"
    # A grain variety at well under $2 a bushel is a cleaning charge, not a seed purchase.
    if unit.lower().startswith("bushel") and qty and total and total / qty < 2:
        return "Cleaning & testing"
    if re.search(r"\b(dk ?\d|p\d{3,4}|l\d{3}pc)|invigor", low) or crops_in(item):
        return "Seed"
    return "Other"


class Book:
    def __init__(self, path, fields):
        self.wb = openpyxl.load_workbook(path, data_only=True)
        self.fields = fields
        info = self.wb["INFORMATION.SHEET"]
        self.farm = text(info["D7"].value)
        self.year = int(info["D8"].value)
        self.acres = number(info["D9"].value)
        self.records = []
        self.warnings = []

    def sheet(self, pattern):
        for ws in self.wb.worksheets:
            if re.match(pattern, ws.title.strip(), re.I):
                return ws
        self.warnings.append(f"{self.year}: no sheet like {pattern}")
        return None

    def rows(self, ws, first, columns):
        for n in range(first, ws.max_row + 1):
            start = text(ws.cell(n, 1).value)
            if start.startswith("---") or start.upper() == "TOTAL":
                return                      # the sheet's own roll-ups sit below this line
            yield n, [ws.cell(n, c).value for c in range(1, columns + 1)]

    def check_month(self, iso, month_no, where):
        if iso and number(month_no) and int(month_no) != int(iso[5:7]):
            self.warnings.append(f"{where}: dated {iso} but the month number column says {int(month_no)} (kept {iso})")

    def expenses(self):
        ws = self.sheet(r"EXPENSE$")
        if not ws:
            return
        for n, v in self.rows(ws, 7, 13):
            month, day, product, company, amount, unit, total, _, tag_i, month_no, tag_k, tag_l, tag_m = v
            item, party = text(product), text(company)
            if not item and not party:
                continue
            where = f"{self.year} costs row {n} ({item}, {party})"
            iso = date(self.year, month, day, where, self.warnings)
            self.check_month(iso, month_no, where)
            qty, unit_name = number(amount), text(unit)
            if qty is None and text(amount) and number(unit) is not None:
                qty, unit_name = number(unit), text(amount)      # quantity and unit typed the other way round
            elif number(unit) is not None:
                unit_name = ""
            total = money(total)
            if total is None:
                self.warnings.append(f"{where}: no dollar amount")
            tags = [text(t) for t in (tag_i, tag_k, tag_l, tag_m) if text(t)]
            years = [int(t) for t in tags if re.fullmatch(r"20[2-4]\d", t)]
            field = [t for t in tags if any(f.lower() in t.lower() for f in self.fields)]
            cat = category(item, tags, unit_name, qty, total)
            found = [] if cat == "Pest control" else crops_in(item, *tags)
            notes = []
            for t in tags:
                if t not in field and not re.fullmatch(r"20[2-4]\d", t) and t not in notes and t.lower() not in ("crop", "seed"):
                    notes.append(t)
            self.records.append({
                "kind": "expense", "date": iso, "item": item, "party": party, "qty": qty, "unit": unit_name,
                "total": total, "category": cat, "crop": found[0] if len(found) == 1 else "",
                "cropYear": years[0] if years else None, "field": field[0] if field else "",
                "notes": ", ".join(notes)})

    def grain(self):
        ws = self.sheet(r"GRAIN SALES")
        if not ws:
            return
        for n, v in self.rows(ws, 7, 15):
            month, day, company, unit, amount, cheque, _, weight, _, protein, price, premium, dock, month_no, extra = v
            party = text(company)
            if not party or (money(cheque) is None and number(amount) is None):
                continue
            item, note = text(unit), text(extra)
            if item.lower() in ("bushels", "bu"):
                item, note = note, ""
            item = item.replace("Lintils", "Lentils")
            where = f"{self.year} grain sales row {n} ({party}, {item})"
            iso = date(self.year, month, day, where, self.warnings)
            self.check_month(iso, month_no, where)
            qty, unit_name, kind = number(amount), "bu", "grain"
            if "straw" in item.lower():
                unit_name, kind = "bales", "straw"
            acres = re.match(r"([\d.]+)\s*acres?", text(amount), re.I)
            if acres or note.lower().startswith("custom"):
                qty, unit_name, kind = float(acres.group(1)) if acres else qty, "acres", "custom"
            total = money(cheque)
            if total is None:
                self.warnings.append(f"{where}: no dollar amount")
            notes = [t for t in (note, text(premium)) if t]
            if text(dock) and number(dock) is None:
                notes.append(text(dock))
            pct = lambda x: round(x * 100, 2) if x is not None and x < 1 else x
            self.records.append({
                "kind": "income", "type": kind, "date": iso, "party": party, "item": item, "qty": qty,
                "unit": unit_name, "total": total,
                "price": number(price) if kind == "grain" else None,
                "weight": number(weight) if kind == "grain" else None,
                "protein": pct(number(protein)), "dockage": pct(number(dock)), "notes": ", ".join(notes)})

    def rebates(self):
        ws = self.sheet(r"SEED (REBATE|REBAITS)")
        if not ws:
            return
        for n, v in self.rows(ws, 8, 6):
            month, day, company, unit, _, cheque = v
            party = text(company)
            if not party or money(cheque) is None:
                continue
            where = f"{self.year} seed rebates row {n} ({party})"
            self.records.append({
                "kind": "income", "type": "rebate", "date": date(self.year, month, day, where, self.warnings),
                "party": party, "item": "Seed rebate", "qty": None, "unit": "", "total": money(cheque), "notes": ""})

    def screenings(self):
        ws = self.sheet(r"SCREENING")
        if not ws:
            return
        for n, v in self.rows(ws, 7, 11):
            month, day, company, _, amount, cheque, _, weight, _, month_no, item = v
            party = text(company)
            if not party or money(cheque) is None:
                continue
            where = f"{self.year} screenings row {n} ({party})"
            iso = date(self.year, month, day, where, self.warnings)
            self.check_month(iso, month_no, where)
            self.records.append({
                "kind": "income", "type": "screening", "date": iso, "party": party, "item": text(item),
                "qty": number(amount), "unit": "bu", "total": money(cheque), "weight": number(weight), "notes": ""})

    def bins(self):
        ws = self.sheet(r"PRO\. ?SHEET")
        if not ws:
            return
        for n, v in self.rows(ws, 3, 4):
            _, variety, total, used = v
            if text(variety) and (number(total) or number(used)):
                self.records.append({"kind": "bin", "year": self.year, "item": text(variety).title(),
                                     "total": number(total), "used": number(used), "unit": "bu", "notes": ""})

    def report_totals(self):
        ws = self.sheet(r"REPORT$")
        return (number(ws["G10"].value), number(ws["G8"].value)) if ws else (None, None)

    def read(self):
        self.expenses()
        self.grain()
        self.rebates()
        self.screenings()
        self.bins()


def record_id(rec, seen):
    """Same entry, same id: loading the file twice adds nothing."""
    key = "|".join(str(rec.get(k, "")) for k in ("kind", "type", "date", "year", "party", "item", "qty", "total"))
    seen[key] = seen.get(key, 0) + 1
    return "imp-" + hashlib.sha1(f"{key}|{seen[key]}".encode()).hexdigest()[:18]


def to_xlsx(path, folder):
    path = pathlib.Path(path).resolve()
    if path.suffix.lower() == ".xlsx":
        return path
    subprocess.run(["soffice", "--headless", "--convert-to", "xlsx", "--outdir", str(folder), str(path)],
                   check=True, capture_output=True, timeout=300)
    out = folder / (path.stem + ".xlsx")
    if not out.exists():
        sys.exit(f"LibreOffice could not read {path.name}")
    return out


def main():
    args = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    args.add_argument("out")
    args.add_argument("books", nargs="+")
    args.add_argument("--fields", default="", help="comma separated farm location names to file under Field")
    a = args.parse_args()
    fields = [f.strip() for f in a.fields.split(",") if f.strip()]
    now = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    records, settings, seen, warnings, mismatch = [], {}, {}, [], False

    with tempfile.TemporaryDirectory() as tmp:
        for i, source in enumerate(a.books):
            folder = pathlib.Path(tmp) / str(i)
            folder.mkdir()
            book = Book(to_xlsx(source, folder), fields)
            book.read()
            for rec in book.records:
                rec.update(id=record_id(rec, seen), src="import", updated=now, by="")
                records.append(rec)
            settings[f"acres:{book.year}"] = {"v": book.acres, "u": now}
            settings["farmName"] = {"v": book.farm, "u": now}
            warnings += book.warnings

            got_in = sum(r["total"] or 0 for r in book.records if r["kind"] == "income")
            got_out = sum(r["total"] or 0 for r in book.records if r["kind"] == "expense")
            sheet_in, sheet_out = book.report_totals()
            print(f"{book.year}: {sum(r['kind'] == 'expense' for r in book.records)} costs, "
                  f"{sum(r['kind'] == 'income' for r in book.records)} sales")
            for label, mine, theirs in (("income", got_in, sheet_in), ("costs", got_out, sheet_out)):
                ok = theirs is not None and abs(mine - theirs) < 0.05
                mismatch |= not ok
                print(f"  {label:7} {mine:>16,.2f}   spreadsheet {theirs or 0:>16,.2f}   {'matches' if ok else 'DIFFERENT'}")

    doc = {"app": "farmpro", "version": 1, "exported": now, "savedAt": now, "replacedAt": "",
           "settings": settings, "records": records, "tombs": {},
           "log": [{"t": now, "text": f"imported {len(records)} records from spreadsheets"}]}
    with gzip.open(a.out, "wt", encoding="utf-8") as f:
        json.dump(doc, f, separators=(",", ":"))
    if warnings:
        print("\nWorth checking:")
        for w in warnings:
            print("  -", w)
    print(f"\nWrote {a.out}")
    return 1 if mismatch else 0


if __name__ == "__main__":
    sys.exit(main())
