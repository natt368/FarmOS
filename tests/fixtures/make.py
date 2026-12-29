# Writes made-up-2030.xlsx and .xls for the tests (needs openpyxl and LibreOffice):  python3 make.py
# Invented data only: this repository is public.
import pathlib, subprocess, tempfile
import openpyxl

HERE = pathlib.Path(__file__).resolve().parent
wb = openpyxl.Workbook()
info = wb.active
info.title = "INFORMATION.SHEET"
info["D7"], info["D8"], info["D9"] = "Test Farm", 2030, 500

def page(name, first, rows):
    ws = wb.create_sheet(name)
    ws["A1"] = name
    for r, row in enumerate(rows, first):
        for c, value in enumerate(row, 1):
            ws.cell(r, c, value)

# month, day, product, company, amount, unit, total, _, tag, month no, tag, tag, tag
page("EXPENSE", 7, [
    ["March", 3, "DK 75 canola", "Seed Co", 40, "bags", 20000, None, "North", 3, "2031"],
    ["April", 9, "46-0-0 Urea", "Co-op", 10, "tonne", 7500.5, None, None, 5],
    ["April", 10, "Durum wheat", "Seed Co", "bushels", 200, 3000, None, None, 4],
    ["May", 1, "Hopper bin", "Bin Place", 1, None, None, None, None, 5],
    ["---"],
    ["April", 1, "not an entry", "roll-up", 1, "x", 999999],
])
# month, day, company, unit, amount, cheque, _, weight, _, protein, price, premium, dock, month no, extra
page("GRAIN SALES ", 7, [
    ["October", 2, "Elevator", "bushels", 1000, 9000, None, 62, None, 0.135, 9, None, 0.02, 10, "Wheat"],
    ["October", 20, "Neighbour", "Straw", 150, 600, None, None, None, None, None, None, None, 10],
    ["November", 5, "Neighbour", "Combining", "120 acres", 4800, None, None, None, None, None, None, None, 11, "custom"],
    ["TOTAL", None, "not an entry", None, 1, 999999],
])
page("SEED REBATE SALES", 8, [["June", 15, "Seed Co", None, None, 1250.25]])
page("SCREENING SALES", 7, [["July", 4, "Feedlot", None, 80, 240, None, 45, None, 7, "Barley screenings"]])
page("PRO. SHEET", 3, [[None, "dk 75-65", 5000, 1200]])
report = wb.create_sheet("REPORT")
report["G8"] = 30500.5            # costs
report["G10"] = 15890.25          # income

with tempfile.TemporaryDirectory() as tmp:
    plain = pathlib.Path(tmp) / "made-up-2030.xlsx"
    wb.save(plain)
    for kind, folder in (('xls:MS Excel 97', HERE), ('xlsx', HERE)):
        source = plain if kind.startswith('xls:') else HERE / "made-up-2030.xls"
        subprocess.run(["soffice", "--headless", "--convert-to", kind, "--outdir", str(folder), str(source)],
                       check=True, capture_output=True)
