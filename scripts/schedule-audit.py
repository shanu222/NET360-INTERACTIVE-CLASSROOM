# Scheduling, as the host and a participant see it (needs a local server on :4000 and Playwright).
#   python3 scripts/schedule-audit.py
import tempfile
from playwright.sync_api import sync_playwright

BASE = "http://localhost:4000"
D = tempfile.gettempdir()
fails = []


def ok(c, w):
    print(("✓ " if c else "✗ ") + w)
    if not c:
        fails.append(w)


HOST = "sessionStorage.setItem('n360.dev.uid','tchSched');localStorage.setItem('n360.dev.name','Shahnawaz');localStorage.setItem('n360.penIntro','1')"

with sync_playwright() as p:
    b = p.chromium.launch(args=["--no-sandbox", "--disable-3d-apis", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
    errs = []
    h = b.new_page(viewport={"width": 1366, "height": 860})
    h.on("pageerror", lambda e: errs.append("host: " + str(e)))
    h.add_init_script(HOST)
    h.goto(f"{BASE}/?create")
    h.wait_for_selector(".whenpick", timeout=15000)

    # Schedule a class
    h.get_by_role("radio", name="Class").click()
    h.get_by_label("Class name").fill("Physics – Heat and Thermodynamics")
    h.get_by_role("radio", name="Schedule for later").click()
    ok(h.locator(".when input[type=date]").is_visible() and h.locator(".when select").is_visible(), "Schedule shows date, time and duration")
    ok("The link works until it ends" in h.locator(".when__hint").inner_text(), "it says when the link stops working")
    h.locator(".when select").select_option("90")
    h.screenshot(path=f"{D}/s1-form.png")
    h.get_by_role("button", name="Schedule class").click()
    h.wait_for_selector(".scheduled", timeout=10000)
    ok(h.locator(".scheduled__ok").is_visible(), "confirmation: your class is scheduled")
    ok(h.get_by_role("link", name="Google Calendar").is_visible(), "Add to Google Calendar")
    code = h.locator(".scheduled .mcard__code b").inner_text().strip()
    ok(len(code) == 6, f"invite code shown ({code})")
    h.screenshot(path=f"{D}/s2-scheduled.png")
    h.get_by_role("button", name="Done").click()
    h.wait_for_selector(".mymeet .mcard", timeout=10000)
    ok("Physics" in h.locator(".mymeet").inner_text(), "it appears under Your meetings and classes")
    h.screenshot(path=f"{D}/s3-list.png")

    # A participant opens the link early
    a = b.new_page(viewport={"width": 1366, "height": 860})
    a.on("pageerror", lambda e: errs.append("participant: " + str(e)))
    a.goto(f"{BASE}/join?code={code}")
    a.wait_for_selector(".waitcard", timeout=10000)
    ok("not started yet" in a.locator(".pill--soon").inner_text().lower(), "participant is told it hasn’t started yet")
    ok("Starts in" in a.locator(".waitcard__count").inner_text(), "with the start time and a countdown")
    t1 = a.locator(".waitcard__count b").inner_text(); a.wait_for_timeout(2100); t2 = a.locator(".waitcard__count b").inner_text()
    ok(t1 != t2, f"the countdown runs ({t1} → {t2})")
    a.screenshot(path=f"{D}/s4-wait.png")
    a.get_by_label("Your name").fill("Ayesha Khan")
    a.get_by_role("button", name="Join when it starts").click()
    ok(a.locator(".waitcard__waiting").is_visible(), "“you’ll join automatically” after giving a name")
    a.screenshot(path=f"{D}/s5-waiting.png")

    # Phone view of the waiting page
    ph = b.new_page(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    ph.goto(f"{BASE}/join?code={code}")
    ph.wait_for_selector(".waitcard", timeout=10000)
    ok(ph.evaluate("() => document.documentElement.scrollWidth <= innerWidth"), "phone: waiting page fits the screen")
    ph.screenshot(path=f"{D}/s6-phone.png", full_page=True)

    # A participant opening the classroom link directly is sent to the waiting page
    d = b.new_page(viewport={"width": 1200, "height": 800})
    sid = h.evaluate("() => fetch('/api/sessions/mine',{headers:{'X-Dev-User':encodeURIComponent(JSON.stringify({uid:'tchSched',name:'Shahnawaz'}))}}).then(r=>r.json()).then(j=>j.sessions.find(x=>x.code==='"+code+"').id)")
    d.add_init_script(f"localStorage.setItem('n360.code.{sid}','{code}');localStorage.setItem('n360.name','Direct Link')")
    d.goto(f"{BASE}/live/{sid}")
    d.wait_for_url("**/join?code=*", timeout=10000)
    ok(d.locator(".waitcard").is_visible() or d.wait_for_selector(".waitcard", timeout=5000) is not None, "a direct classroom link before the start goes to the waiting page")

    # Change the time, then start
    mine = h.locator(".mymeet .mcard", has_text=code)
    mine.locator(".iconbtn[aria-label='Change the time']").click()
    ok(h.locator(".mcard__edit .when").is_visible(), "Change the time opens date and time")
    h.get_by_role("button", name="Save new time").click()
    h.wait_for_selector(".mcard__actions", timeout=8000)
    mine.locator(".btn--primary", has_text="Start").click()
    h.wait_for_url("**/host/**", timeout=10000)
    a.wait_for_url("**/live/**", timeout=20000)
    ok(True, "host clicks Start → the waiting participant joins automatically")
    a.wait_for_timeout(2500)
    a.screenshot(path=f"{D}/s7-joined.png")

    # Cancel another one
    h2 = b.new_page(viewport={"width": 1366, "height": 860}); h2.add_init_script(HOST)
    h2.goto(f"{BASE}/?create"); h2.wait_for_selector(".whenpick")
    h2.get_by_label("Meeting name").fill("Staff meeting")
    h2.get_by_role("radio", name="Schedule for later").click()
    h2.get_by_role("button", name="Schedule meeting").click()
    h2.wait_for_selector(".scheduled"); code2 = h2.locator(".scheduled .mcard__code b").inner_text().strip()
    h2.get_by_role("button", name="Done").click(); h2.wait_for_selector(".mymeet .mcard")
    row = h2.locator(".mymeet .mcard", has_text="Staff meeting")
    row.locator(".iconbtn[aria-label^='Cancel']").click()
    row.get_by_role("button", name="Cancel meeting").click()
    h2.wait_for_timeout(1500)
    ok(h2.locator(".mymeet .mcard", has_text="Staff meeting").count() == 0, "a cancelled meeting leaves the list")
    c = b.new_page(viewport={"width": 1200, "height": 800}); c.goto(f"{BASE}/join?code={code2}")
    c.wait_for_selector(".gone", timeout=8000)
    ok("cancelled" in c.locator(".gone").inner_text(), "its link says the host cancelled it")
    c.screenshot(path=f"{D}/s8-cancelled.png")
    h2.screenshot(path=f"{D}/s9-list-live.png")

    ok(not errs, "no page errors" + ("" if not errs else f": {errs[:3]}"))
    b.close()

print("\n" + ("All checks passed" if not fails else f"{len(fails)} failed"))
