# Makes one small file of each kind for the test (run in CI only).
import sys, os
out = sys.argv[1]; os.makedirs(out, exist_ok=True)
import docx; d = docx.Document(); d.add_heading('Hello Word', 1); d.add_paragraph('Body text with bold words.'); d.save(f'{out}/t.docx')
import openpyxl; wb = openpyxl.Workbook(); ws = wb.active; ws.title = 'Sales'; ws.append(['Name', 'Qty']); ws.append(['Apple', 3]); ws.append(['Pear, ripe', 5]); wb.create_sheet('Second').append(['x']); wb.save(f'{out}/t.xlsx')
import pptx; pr = pptx.Presentation(); s = pr.slides.add_slide(pr.slide_layouts[1]); s.shapes.title.text = 'Slide title'; s.placeholders[1].text = 'First point'; pr.save(f'{out}/t.pptx')
from reportlab.pdfgen import canvas; c = canvas.Canvas(f'{out}/t.pdf'); c.drawString(100, 750, 'Hello PDF'); c.showPage(); c.drawString(100, 750, 'Page two'); c.save()
print('fixtures ready')
