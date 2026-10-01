from pathlib import Path
from PIL import Image, ImageDraw
import hashlib, json, struct
from datetime import datetime, timezone

root = Path(__file__).parent
out = root / 'play-ready'
out.mkdir(exist_ok=True)
scenes = [('01-lobby', 'Command deck / lobby'), ('02-briefing', 'Signal-recovery mission briefing'), ('03-live-battle', 'Live automatic battle'), ('04-result', 'Actual OP-03 completion: 3/3 signals, 00:41'), ('05-locker', 'Cosmetic signal locker, no real-money billing shown')]
entries = []
thumbs = []
for stem, scene in scenes:
    source = root / 'originals' / (stem + '.png')
    im = Image.open(source).convert('RGB')
    w, h = im.size
    # No resampling/cropping: preserve every original pixel, centered on black.
    size = (1485, 2640) if h > w else (2640, 1485)
    canvas = Image.new('RGB', size, (0, 0, 0))
    x, y = (size[0]-w)//2, (size[1]-h)//2
    canvas.paste(im, (x,y))
    target = out / (stem + '.png')
    canvas.save(target)
    check = Image.open(target)
    raw = target.read_bytes()
    bit_depth, color_type = raw[24], raw[25]
    assert check.mode == 'RGB' and bit_depth == 8 and color_type == 2
    assert min(size) >= 320 and max(size) <= 3840 and max(size) <= 2*min(size)
    assert canvas.crop((x,y,x+w,y+h)).tobytes() == im.tobytes()
    digest = hashlib.sha256(raw).hexdigest()
    entries.append({'scene': scene, 'original': str(source.relative_to(root)), 'file': str(target.relative_to(root)), 'original_dimensions': [w,h], 'dimensions': list(size), 'format': 'PNG RGB 24-bit, no alpha', 'padding': {'left':x,'top':y,'right':size[0]-w-x,'bottom':size[1]-h-y,'color':'#000000'}, 'transformation':'Opaque RGB conversion and black letterbox/pillarbox only; no crop, resize, overlay, or gameplay changes', 'sha256': digest, 'original_sha256': hashlib.sha256(source.read_bytes()).hexdigest(), 'source':'New adb exec-out screencap -p -d 4630946564756762243 capture from physical SM-F741N', 'vision_inspected': True})
    thumb = canvas.copy()
    thumb.thumbnail((500,440))
    thumbs.append((stem,thumb))
assert len(entries) == 5 and len({e['sha256'] for e in entries}) == 5
sheet = Image.new('RGB',(1560,1000),(30,30,30))
d = ImageDraw.Draw(sheet)
for i,(stem,thumb) in enumerate(thumbs):
    x,y = (i%3)*520,(i//3)*500
    d.text((x+12,y+10),stem,fill='white')
    sheet.paste(thumb,(x+(520-thumb.width)//2,y+45))
sheet.save(root/'contact-sheet.jpg',quality=93)
manifest = {'generated_at_utc':datetime.now(timezone.utc).isoformat(),'package':'com.toris.tokenfront.tokenfront','device':'Samsung SM-F741N','installed_version':{'versionName':'1.1.0','versionCode':2,'debuggable':True},'requested_latest_build':{'versionName':'1.3.0','versionCode':1789986566},'release_match_verified':False,'upload_authorized':False,'uploaded':False,'count':len(entries),'status':'Five genuine captures, format validated; publication requires release-version/content approval because installed build is older debug 1.1.0, not latest 1.3.0. No upgrade attempted.','requirements_source':'https://support.google.com/googleplay/android-developer/answer/9866151?hl=en','requirements_checked':'Official page fetched during this run: JPEG or 24-bit PNG without alpha; min dimension 320, max 3840, longest no more than twice shortest. Games recommendation guidance: at least three 16:9 landscape or 9:16 portrait screenshots at minimum 1920x1080 or 1080x1920. Padding meets file ratios but does not establish promotional eligibility.','preservation':'No uninstall, pm clear, save injection, purchases, ad clicks, account/privacy/consent or device display settings changes. Normal mission play completed OP-03 and may update game progress; no prior save removed. Device left on result screen.','blocked_scenes':[],'caveats':['Installed title is TOKENFRONT, not verified current AI 전쟁 시뮬레이터 release.','Lobby/locker have tall-screen wrapping and naturally scrollable content; result has overlapping narrative and localization issue. These are authentic UI, not edited out.','Live WIN/OUT/LV labels are combat feedback: repository lib/game/tokenfront_game.dart declares combatWinCode and combatOutCode; not an injected debug overlay. Screenshot remains visibly busy.','No system/notification/private screen included.','Black padding preserves every source pixel without scaling; originals exceed allowed 2:1 ratio and are not upload files.','Contact sheet is review-only, not a Play screenshot.'],'screenshots':entries}
(root/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
print(json.dumps({'verified_count':len(entries),'unique_count':len({e['sha256'] for e in entries}),'manifest':str(root/'manifest.json'),'contact_sheet':str(root/'contact-sheet.jpg'),'paths':[str(root/e['file']) for e in entries]},indent=2))
