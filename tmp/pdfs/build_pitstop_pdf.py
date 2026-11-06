from pathlib import Path
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.colors import HexColor
from reportlab.lib.utils import ImageReader
from PIL import Image
import textwrap
ROOT=Path('/Users/mf/dev/fastlane-proj');KIT=ROOT/'output/brand-kit/pitstop-2026-11-05';OUT=ROOT/'output/pdf/pitstop-brand-kit.pdf'
for weight in [400,500,600,700]:pdfmetrics.registerFont(TTFont(f'Inter{weight}',str(ROOT/f'apps/web/public/fonts/Inter-{weight}.ttf')))
W,H=960,640; M=52
C={'ink':'#191916','paper':'#FFFDFA','ground':'#F1EEE8','orange':'#BB5727','muted':'#696865','line':'#E5E2DD'}
c=canvas.Canvas(str(OUT),pagesize=(W,H));c.setTitle('Pitstop | Brand identity and guidelines');c.setAuthor('Pitstop');c.setSubject('Brand board, logo system, colors, typography, voice, usage and application concepts');c.setPageCompression(1)
page=0

def color(v):return HexColor(C.get(v,v))
def box(x,y,w,h,fill,stroke=None,r=0):
 c.setFillColor(color(fill));c.setStrokeColor(color(stroke or fill))
 if r:c.roundRect(x,y,w,h,r,fill=1,stroke=bool(stroke))
 else:c.rect(x,y,w,h,fill=1,stroke=bool(stroke))
def txt(s,x,y,size=14,weight=400,fill='ink'):
 c.setFillColor(color(fill));c.setFont(f'Inter{weight}',size);c.drawString(x,y,s)
def para(s,x,y,width,size=13,leading=20,fill='muted',weight=400):
 words=s.split();lines=[];line=''
 for word in words:
  trial=(line+' '+word).strip()
  if pdfmetrics.stringWidth(trial,f'Inter{weight}',size)>width and line:lines.append(line);line=word
  else:line=trial
 if line:lines.append(line)
 for line in lines:txt(line,x,y,size,weight,fill);y-=leading
 return y

def img(path,x,y,w,h):
 with Image.open(path) as im:iw,ih=im.size
 scale=min(w/iw,h/ih);dw,dh=iw*scale,ih*scale
 c.drawImage(str(path),x+(w-dw)/2,y+(h-dh)/2,dw,dh,mask='auto')

def logo(x,y,w=280,variant='ink',kind='horizontal'):
 p=KIT/f'logos/pitstop-{kind}-{variant}.png';with_h={'horizontal':112/500,'wordmark':100/366,'mark':104/140}[kind];img(p,x,y,w,w*with_h)

def start(title=None,kicker=None,dark=False):
 global page
 page+=1;bg='ink' if dark else 'paper';fg='paper' if dark else 'ink';box(0,0,W,H,bg)
 txt('PITSTOP',M,H-35,10,700,fg);txt('BRAND IDENTITY / V1.0',W-237,H-35,9,500,'muted' if not dark else 'ground')
 c.setStrokeColor(color('line' if not dark else '#3A3A36'));c.setLineWidth(.6);c.line(M,47,W-M,47)
 txt('Make your next move.',M,29,9,500,fg);txt(f'{page:02} / 10',W-M-42,29,9,500,fg)
 if kicker:txt(kicker.upper(),M,H-86,11,600,'orange' if not dark else 'ground')
 if title:txt(title,M,H-133,34,600,fg)

def finish():c.showPage()

# 01 / cover
start(dark=True)
logo(M,438,360,'white')
txt('Make your',M,322,70,600,'paper');txt('next move.',M,244,70,600,'paper')
para('A focused identity for strategy, content, and momentum.',M,181,440,17,25,'ground')
box(676,136,232,286,'orange',r=4);logo(702,205,180,'white','mark')
txt('Brand kit & guidelines',M,90,12,500,'paper');txt('NOVEMBER 2026',746,90,10,500,'ground')
finish()
# 02 / board
start('The identity at a glance.','01 / Brand board')
img(KIT/'pitstop-brand-board.png',M,70,398,420)
txt('A clear path forward.',490,455,25,600)
y=para('Pitstop brings strategy, content, and next steps into one focused marketing workspace.',490,419,380,15,23)
y=para('The slanted P suggests progress. A lowercase wordmark makes the identity approachable. Warm neutrals give the work room to breathe; burnt orange provides direction.',490,y-16,380,14,22)
for i,(label,desc) in enumerate([('Audience','Founders and small marketing teams.'),('Promise','Turn scattered work into steady momentum.'),('Tagline','Make your next move.')]):
 yy=257-i*62;txt(label.upper(),490,yy,10,600,'orange');para(desc,490,yy-22,370,13,19,'ink')
finish()
# 03 / logo variants
start('One identity. Nine variations.','02 / Logo system')
colw=274;rowh=120;gap=17
for row,(name,variant,bg) in enumerate([('INK','ink','ground'),('ORANGE','orange','paper'),('REVERSED','white','ink')]):
 for col,kind in enumerate(['mark','wordmark','horizontal']):
  x=M+col*(colw+gap);y=337-row*(rowh+12)
  box(x,y,colw,rowh,bg,'line',6);txt(name+' / '+kind.upper(),x+15,y+rowh-22,8,500,'paper' if variant=='white' else 'muted')
  if kind=='mark':logo(x+91,y+20,92,variant,kind)
  elif kind=='wordmark':logo(x+45,y+29,184,variant,kind)
  else:logo(x+25,y+30,224,variant,kind)
para('Horizontal logo for primary placements. Wordmark when space is simple. Standalone P for app icons, avatars, and small brand signatures.',M,63,850,10,15)
finish()
# 04 / color
start('Warm foundations. Clear emphasis.','03 / Color palette')
items=[('Warm ink','ink','Headings, primary logo, dark surfaces.'),('Paper','paper','Primary canvas and reversed artwork.'),('Burnt orange','orange','Action, emphasis, and brand moments.'),('Warm ground','ground','Secondary surfaces and quiet fields.'),('Soft graphite','muted','Secondary text on paper.'),('Paper edge','line','Decorative rules and subtle dividers.')]
for i,(name,key,use) in enumerate(items):
 x=M+(i%3)*291;y=309-(i//3)*160
 box(x,y+57,274,80,key,'line',4);txt(name,x,y+34,17,600);txt(C[key],x,y+12,11,500,'orange');para(use,x,y-10,265,11,16)
box(M,87,599,13,'ground');box(M+599,87,171,13,'ink');box(M+770,87,86,13,'orange')
txt('Suggested balance: 70% paper & ground / 20% ink / 10% orange',M,66,10,500)
finish()
# 05 / typography
start('Clear ideas. Forward motion.','04 / Typography')
txt('Inter',M,360,112,600);txt('Aa Bb Cc 0123456789',M+3,304,24,400)
para('Use a compact, confident hierarchy. Keep headings tightly tracked and body copy naturally spaced.',M+4,262,400,14,22)
for i,(weight,label) in enumerate([(400,'Regular'),(500,'Medium'),(600,'Semibold'),(700,'Bold')]):txt(f'{label} / {weight}',570,416-i*49,25,weight)
roles=[('DISPLAY','64-80 px / 1.05','Inter Semibold'),('HEADLINE','32-40 px / 1.15','Inter Semibold'),('BODY','16-18 px / 1.6','Inter Regular'),('LABEL','12-14 px / 1.4','Inter Medium')]
for i,(role,spec,font) in enumerate(roles):
 x=M+i*219;box(x,83,201,112,'ground',r=6);txt(role,x+16,168,10,600,'orange');txt(spec,x+16,137,14,600);txt(font,x+16,112,11,400,'muted')
finish()
# 06 / rules
start('Give the logo room to move.','05 / Usage & legibility')
box(M,221,446,263,'ground',r=8)
# A visible clear-space diagram around primary artwork.
c.setStrokeColor(color('orange'));c.setDash(4,3);c.rect(91,292,368,118,fill=0,stroke=1);c.setDash()
logo(117,318,316)
txt('1/4 mark-height clear space on every side',89,260,12,500)
txt('Keep the shape intact.',548,456,23,600)
y=para('Preserve the slant, proportions, and flat colors. Place the logo on a calm, simple background.',548,419,350,14,22)
y=para('Use ink on paper or warm ground. Use white on ink or burnt orange. Orange is an expressive option on paper.',548,y-18,350,14,22)
y=para('Avoid stretching, rotating, outlining, drop shadows, or different colors within one mark.',548,y-18,350,14,22)
txt('MINIMUM DIGITAL WIDTH',M,169,10,600,'orange');txt('P mark: 24 px',M,138,18,600);txt('Horizontal logo: 140 px',285,138,18,600)
para('For small copy, use ink or graphite on paper, or paper on ink/orange. Keep paper edge decorative. Use text or shape alongside color to communicate state.',M,100,850,12,18)
finish()
# 07 / voice and graphic language
start('Direct. Useful. Assured.','06 / Voice & visual language')
for i,(title,body) in enumerate([('Lead with the next step.','Use concrete verbs and specific outcomes. Say what the person can do next.'),('Sound like a collaborator.','Keep the tone calm, capable, and approachable. Short sentences do the work.'),('Earn the promise.','Use claims the product can support. Avoid inflated growth promises and invented metrics.')]):
 x=M+i*291;txt(title,x,442,18,600);para(body,x,409,267,14,22)
box(M,175,856,118,'ground',r=7)
txt('Turn this idea into a campaign.',M+24,252,24,600);txt('Your next post starts here.',M+24,213,20,500)
para('Warm flat fields, generous margins, thin rules, and occasional slanted lane motifs form the graphic language. Keep the layout spacious and the orange purposeful.',M,137,840,14,22)
finish()
# 08-10 / mockups
for title,kicker,name,caption in [
 ('A tactile brand presence.','07 / Stationery','pitstop-stationery.png','Application concept: letterhead, business card, notebook, envelope, and sticker.'),
 ('Built to wear and carry.','08 / Merchandise','pitstop-merchandise.png','Application concept: T-shirt, embroidered cap, canvas tote, and ceramic mug.'),
 ('The identity on screen.','09 / Digital campaign','pitstop-digital-campaign.png','Application concept: laptop landing page, mobile campaign graphic, and printed postcard.')]:
 start(title,kicker);img(KIT/'mockups'/name,M,88,856,390);para(caption,M,70,850,10,15)
 if name=='pitstop-digital-campaign.png':txt('Mockups are AI-generated visual concepts. Use the supplied SVG logos for exact production artwork.',M,55,8,400,'muted')
 finish()
c.save()
from pypdf import PdfReader
r=PdfReader(str(OUT));assert len(r.pages)==10
for i,p in enumerate(r.pages):assert len(p.extract_text().strip())>30,i
print(f'Created {OUT} ({OUT.stat().st_size/1024/1024:.1f} MB), 10 pages, embedded Inter fonts.')
