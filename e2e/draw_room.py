"""Smoke test in a fresh Home Assistant: draw, stretch, move, type, touch, add and capture rooms."""

import json
import os
import re
import time
import urllib.parse
import urllib.request

from playwright.sync_api import expect, sync_playwright
from websockets.sync.client import connect

BASE_URL = os.environ.get("HA_URL", "http://homeassistant-e2e:8123")
CLIENT_ID = f"{BASE_URL}/"
# The account of a throwaway instance that lives only for this run.
USERNAME = "e2e"
PASSWORD = "e2e-throwaway-password"
TIMEOUT_S = 180


def post(path, body, token=None, form=False):
    data = urllib.parse.urlencode(body) if form else json.dumps(body)
    headers = {"Content-Type": "application/x-www-form-urlencoded" if form else "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(BASE_URL + path, data.encode(), headers)
    with urllib.request.urlopen(request) as response:
        return json.loads(response.read())


def wait_for_home_assistant():
    deadline = time.monotonic() + TIMEOUT_S
    while True:
        try:
            urllib.request.urlopen(f"{BASE_URL}/api/onboarding", timeout=5)
            return
        except OSError:
            if time.monotonic() > deadline:
                raise
            time.sleep(2)


def onboard():
    """Creates the admin user and finishes onboarding; returns an access token."""
    code = post(
        "/api/onboarding/users",
        {
            "client_id": CLIENT_ID,
            "name": "Steve",
            "username": USERNAME,
            "password": PASSWORD,
            "language": "en",
        },
    )["auth_code"]
    token = post(
        "/auth/token",
        {"grant_type": "authorization_code", "code": code, "client_id": CLIENT_ID},
        form=True,
    )["access_token"]
    post("/api/onboarding/core_config", {}, token)
    post("/api/onboarding/analytics", {}, token)
    post(
        "/api/onboarding/integration",
        {"client_id": CLIENT_ID, "redirect_uri": f"{BASE_URL}/?auth_callback=1"},
        token,
    )
    return token


def add_spatial(token):
    flow = post("/api/config/config_entries/flow", {"handler": "spatial"}, token)
    if flow["type"] == "form":
        flow = post(f"/api/config/config_entries/flow/{flow['flow_id']}", {}, token)
    assert flow["type"] == "create_entry", flow


class Websocket:
    def __init__(self, token):
        self._socket = connect(BASE_URL.replace("http", "ws", 1) + "/api/websocket")
        self._socket.recv()
        self._socket.send(json.dumps({"type": "auth", "access_token": token}))
        assert json.loads(self._socket.recv())["type"] == "auth_ok"
        self._id = 0

    def call(self, message_type, **fields):
        self._id += 1
        self._socket.send(json.dumps({"id": self._id, "type": message_type, **fields}))
        while (reply := json.loads(self._socket.recv()))["id"] != self._id:
            pass
        assert reply["success"], reply
        return reply["result"]


def features_named(websocket, name):
    features = websocket.call("spatial/geojson")["features"]
    return [feature for feature in features if feature["properties"]["name"] == name]


def wait_for_features(websocket, name):
    """The area's features once its save has arrived, or none after 10 s."""
    deadline = time.monotonic() + 10
    while not (features := features_named(websocket, name)) and time.monotonic() < deadline:
        time.sleep(0.5)
    return features


def drag(page, start, end):
    page.mouse.move(*start)
    page.mouse.down()
    page.mouse.move(*end, steps=10)
    page.mouse.up()


def corners_on_screen(panel, ring):
    """Page pixels of the ring's corners, without the closing one."""
    return panel.evaluate(
        """(panel, ring) => {
            const map = panel._map;
            const box = map.getContainer().getBoundingClientRect();
            return ring.map((at) => {
                const point = map.project(at);
                return [box.left + point.x, box.top + point.y];
            });
        }""",
        ring[:-1],
    )


def top_right_on_screen(panel, ring):
    """Page pixels of the ring's corner furthest right and up on the screen."""
    return max(corners_on_screen(panel, ring), key=lambda corner: corner[0] - corner[1])


def area_m2(websocket, name):
    return features_named(websocket, name)[0]["properties"]["area_m2"]


def wait_for_change(websocket, name, before_m2):
    """The area's area_m2 once it differs from the given one, or as it is after 10 s."""
    deadline = time.monotonic() + 10
    while (now_m2 := area_m2(websocket, name)) == before_m2 and time.monotonic() < deadline:
        time.sleep(0.5)
    return now_m2


def wait_for_still_map(panel):
    """Waits until the panel has rendered and its camera is the same over ten frames."""
    panel.evaluate(
        """async (panel) => {
            const map = panel._map;
            let last, still = 0;
            while (still < 10) {
                await panel.updateComplete;
                await new Promise(requestAnimationFrame);
                const now = JSON.stringify([map.getCenter(), map.getZoom(), map.getBearing()]);
                still = !map.isMoving() && now === last ? still + 1 : 0;
                last = now;
            }
        }"""
    )


def settle(panel):
    """Waits until the save has settled and the map stands still: a press before does nothing."""
    expect(panel.get_by_role("button", name="Undo")).to_be_enabled()
    wait_for_still_map(panel)


def right_wall_on_screen(panel, websocket, name):
    """Page pixels of the middle of the room's wall furthest right on the screen."""
    ring = features_named(websocket, name)[0]["geometry"]["coordinates"][0]
    top, bottom = sorted(corners_on_screen(panel, ring), key=lambda corner: -corner[0])[:2]
    return (top[0] + bottom[0]) / 2, (top[1] + bottom[1]) / 2


def stretch_right_wall(page, panel, websocket, name, by_px):
    """Drags the selected room's right wall `by_px` out; returns its area_m2 before and after."""
    settle(panel)
    before = area_m2(websocket, name)
    x, y = right_wall_on_screen(panel, websocket, name)
    drag(page, (x - 3, y), (x - 3 + by_px, y))
    after = wait_for_change(websocket, name, before)
    settle(panel)
    return before, after


def move_shared_wall(page, panel, websocket):
    """Selects Kitchen, pulls its wall against Bedroom 40 px in, pushes it 80 px out and undoes
    that; returns Bedroom's area_m2 as drawn, and both rooms' area_m2 after each of the three."""

    def both():
        settle(panel)
        return area_m2(websocket, "Kitchen"), area_m2(websocket, "Bedroom")

    drawn = both()
    x, y = right_wall_on_screen(panel, websocket, "Kitchen")
    page.mouse.click(x - 40, y)
    drag(page, (x - 3, y), (x - 43, y))
    wait_for_change(websocket, "Bedroom", drawn[1])
    pulled = both()
    x, y = right_wall_on_screen(panel, websocket, "Kitchen")
    drag(page, (x - 3, y), (x + 77, y))
    wait_for_change(websocket, "Bedroom", pulled[1])
    pushed = both()
    panel.get_by_role("button", name="Undo").click()
    wait_for_change(websocket, "Bedroom", pushed[1])
    return drawn, pulled, pushed, both()


def type_width(panel, websocket, name, wider_m):
    """Types a width `wider_m` over the one the field shows; returns it, the room's area_m2 before
    and after, and the width the field then shows."""
    settle(panel)
    before = area_m2(websocket, name)
    button = panel.get_by_role("button", name=re.compile(f"^Width of {name},"))

    def shown():
        return float(re.search(r", ([\d.]+) m\.", button.get_attribute("aria-label")).group(1))

    width = round(shown() + wider_m, 1)
    button.click()
    field = panel.get_by_role("textbox", name=f"Width of {name}")
    field.fill(str(width))
    field.press("Enter")
    after = wait_for_change(websocket, name, before)
    settle(panel)
    return width, before, after, shown()


def open_panel(page):
    """Logs in and opens the panel on the Ground floor."""
    # Proves the panel draws without map tiles.
    page.route("**/api/map_tiles/**", lambda route: route.abort())
    page.goto(f"{BASE_URL}/spatial")
    page.get_by_role("textbox", name="Username").fill(USERNAME)
    page.get_by_role("textbox", name="Password").fill(PASSWORD)
    page.get_by_role("button", name="Log in").click()
    panel = page.locator("spatial-panel")
    panel.locator(".maplibregl-canvas").wait_for()
    panel.get_by_role("button", name="Ground", exact=True).click()
    return panel


class Fingers:
    """Touch events as a screen sends them; Playwright's own touchscreen only taps."""

    def __init__(self, page):
        self._page = page
        self._cdp = page.context.new_cdp_session(page)
        self._resting = ()

    def rest(self, point):
        """A finger that stays where it is, down until the next `up`."""
        self._resting = (point,)
        self._send("touchStart", self._resting)

    def down(self, *points):
        self._send("touchStart", (*self._resting, *points))

    def slide(self, start, end, steps=10):
        for step in range(1, steps + 1):
            moving = tuple(a + (b - a) * step / steps for a, b in zip(start, end, strict=True))
            self._send("touchMove", (*self._resting, moving))
            self._page.wait_for_timeout(16)

    def up(self):
        self._resting = ()
        self._send("touchEnd", [])

    def _send(self, kind, points):
        touches = [{"x": x, "y": y, "id": finger} for finger, (x, y) in enumerate(points)]
        self._cdp.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": touches})


def flick(panel, start, end):
    """A finger that drags as soon as it lands; returns how far the map moved with it still down.
    Made in the page, where no hold timer fits between the touch and its first move: sent from here
    one by one, a busy computer delivers that move after the hold has run out."""
    return panel.evaluate(
        """async (panel, [start, end]) => {
            const map = panel._map;
            const target = map.getCanvas();
            const before = map.getCenter().toArray();
            const send = (type, [clientX, clientY]) => {
                const touch = new Touch({ identifier: 0, target, clientX, clientY });
                const down = type === "touchend" ? [] : [touch];
                const lists = { touches: down, targetTouches: down, changedTouches: [touch] };
                const event = { bubbles: true, cancelable: true, composed: true, ...lists };
                target.dispatchEvent(new TouchEvent(type, event));
            };
            send("touchstart", start);
            for (let step = 1; step <= 10; step++) {
                send("touchmove", start.map((from, i) => from + ((end[i] - from) * step) / 10));
                await new Promise(requestAnimationFrame);
            }
            const after = map.getCenter().toArray();
            send("touchend", end);
            return Math.max(...after.map((now, i) => Math.abs(now - before[i])));
        }""",
        [start, end],
    )


def draw_by_touch(websocket, name, next_name):
    """On a phone, four times from the same empty spot: a quick drag, a hold that a second finger
    joins, a hold and drag, and after an undo one with a finger resting on the header; returns for
    each how far the map moved and the features. Then a hold just outside the last one's right
    wall; returns the features of `next_name`, the next room to place, and of `name` after it."""
    with sync_playwright() as playwright:
        context = playwright.chromium.launch().new_context(
            viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True
        )
        page = context.new_page()
        panel = open_panel(page)
        panel.get_by_role("button", name=name, exact=True).click()
        wait_for_still_map(panel)
        # Out far enough for empty floor beside the rooms.
        panel.evaluate("(panel) => panel._map.jumpTo({ zoom: panel._map.getZoom() - 1 })")
        fingers = Fingers(page)
        box = panel.locator("#map").bounding_box()
        start = (box["x"] + 60, box["y"] + box["height"] - 260)
        end = (start[0] + 120, start[1] + 90)

        def centre():
            return panel.evaluate("(panel) => panel._map.getCenter().toArray()")

        def quick_drag():
            page.wait_for_timeout(1000)
            moved = flick(panel, start, end)
            page.wait_for_timeout(1000)
            return moved, features_named(websocket, name)

        def gesture(hold_ms, second_finger=False, resting=False):
            page.wait_for_timeout(1000)
            before = centre()
            if resting:
                fingers.rest((box["x"] + box["width"] / 2, box["y"] / 2))
            fingers.down(start)
            if second_finger:
                page.wait_for_timeout(100)
                fingers.down(start, (start[0] + 150, start[1]))
            page.wait_for_timeout(hold_ms)
            fingers.slide(start, end)
            # With the finger still down: a floor's last room makes the panel frame the house again.
            moved = max(abs(now - then) for now, then in zip(centre(), before, strict=True))
            fingers.up()
            page.wait_for_timeout(1000)
            return moved, features_named(websocket, name)

        home, zoom = centre(), panel.evaluate("(panel) => panel._map.getZoom()")

        def go_home():
            panel.evaluate(
                "(panel, [center, zoom]) => panel._map.jumpTo({ center, zoom })", [home, zoom]
            )

        quick = quick_drag()
        # Back where it was, so the next two start on empty floor too.
        go_home()
        second, held = gesture(hold_ms=400, second_finger=True), gesture(hold_ms=350)
        panel.get_by_role("button", name="Undo").click()
        deadline = time.monotonic() + 10
        while features_named(websocket, name) and time.monotonic() < deadline:
            time.sleep(0.5)
        assert not features_named(websocket, name), "Undo left the room"
        go_home()
        resting = gesture(hold_ms=350, resting=True)
        wait_for_still_map(panel)
        ring = resting[1][0]["geometry"]["coordinates"][0]
        corners = corners_on_screen(panel, ring)
        # Within a finger's reach of the wall, which the room's own handle had before.
        beside = (max(x for x, _ in corners) + 10, sum(y for _, y in corners) / len(corners))
        fingers.down(beside)
        page.wait_for_timeout(350)
        fingers.slide(beside, (beside[0] + 100, beside[1] + 90))
        fingers.up()
        drawn = wait_for_features(websocket, next_name)
        return quick, second, held, resting, (drawn, features_named(websocket, name))


def empty_floor(panel, websocket):
    """Zooms out and returns page pixels of a spot right of every room."""
    wait_for_still_map(panel)
    panel.evaluate("(panel) => panel._map.jumpTo({ zoom: panel._map.getZoom() - 1 })")
    wait_for_still_map(panel)
    corners = [
        corner
        for feature in websocket.call("spatial/geojson")["features"]
        for corner in corners_on_screen(panel, feature["geometry"]["coordinates"][0])
    ]
    return max(x for x, _ in corners) + 40, min(y for _, y in corners)


def add_new_room(websocket):
    """With every room of the floor placed, draws a box and discards it, then draws it again and
    adds it; returns the areas before, after Discard and after Add room, and the new room."""

    def areas():
        return {area["area_id"] for area in websocket.call("config/area_registry/list")}

    with sync_playwright() as playwright:
        page = playwright.chromium.launch().new_page(viewport={"width": 1280, "height": 800})
        panel = open_panel(page)
        x, y = empty_floor(panel, websocket)
        question = panel.get_by_text("Add a new room?")
        before = areas()
        drag(page, (x, y), (x + 100, y + 80))
        question.wait_for()
        panel.get_by_role("button", name="Discard").click()
        question.wait_for(state="hidden")
        discarded = areas()
        drag(page, (x, y), (x + 100, y + 80))
        panel.get_by_role("button", name="Add room").click()
        name = panel.locator("spatial-area-strip input").input_value()
        return before, discarded, areas(), wait_for_features(websocket, name)


def draw_rooms(websocket, kitchen_id):
    """Draws Kitchen, stretches it, draws Bedroom from 5 px right of Kitchen's top right corner,
    all without a click, moves their shared wall, then types Kitchen's width; returns Kitchen,
    Kitchen's areas around the stretch, Bedroom, Kitchen's neighbours then, the areas of the wall
    moves and what the typed width gave."""
    with sync_playwright() as playwright:
        page = playwright.chromium.launch().new_page(viewport={"width": 1280, "height": 800})
        panel = open_panel(page)
        # Without an outline the Building pill comes first.
        panel.get_by_role("button", name="Kitchen", exact=True).click()
        box = panel.locator("#map").bounding_box()
        x = box["x"] + box["width"] / 2 - 75
        y = box["y"] + box["height"] / 2 - 75
        drag(page, (x, y), (x + 150, y + 150))
        kitchen = wait_for_features(websocket, "Kitchen")
        assert len(kitchen) == 1, kitchen
        stretched = stretch_right_wall(page, panel, websocket, "Kitchen", 60)
        ring = features_named(websocket, "Kitchen")[0]["geometry"]["coordinates"][0]
        corner_x, corner_y = top_right_on_screen(panel, ring)
        drag(page, (corner_x + 5, corner_y), (corner_x + 155, corner_y + 150))
        bedroom = wait_for_features(websocket, "Bedroom")
        # Before the wall moves, which the last undo only takes back in part.
        adjacent = websocket.call("spatial/area/adjacent", area_id=kitchen_id)["area_ids"]
        moves = move_shared_wall(page, panel, websocket)
        typed = type_width(panel, websocket, "Kitchen", 0.5)
        return kitchen, stretched, bedroom, adjacent, moves, typed


# In the floor's own order, which is the order the panel asks for them: the area's share of the
# outline as left, top, right and bottom in 40ths across and 34ths down, so a metre is 4 of each.
FLOOR_PLAN = {
    "Living Room": (0, 0, 24, 20),
    "Kitchen": (24, 0, 40, 20),
    "Bedroom": (0, 20, 16, 34),
    "Toilet": (16, 20, 24, 34),
    "Hall": (24, 20, 40, 34),
}
NEIGHBOURS = {
    "Living Room": {"Kitchen", "Bedroom", "Toilet"},
    "Kitchen": {"Living Room", "Hall"},
    "Bedroom": {"Living Room", "Toilet"},
    "Toilet": {"Living Room", "Bedroom", "Hall"},
    "Hall": {"Kitchen", "Toilet"},
}
# 10.0 by 8.5 m in lattice units of 2.5 cm.
OUTLINE_UNITS = [(0, 0), (400, 0), (400, 340), (0, 340), (0, 0)]


def lon_lat(frame, point):
    """The lon/lat of a lattice point of the site's published frame."""
    (a, b), (c, d) = frame["to_lattice"]
    x, y = point
    det = a * d - b * c
    return [
        frame["origin"][0] + (d * x - b * y) / det,
        frame["origin"][1] + (a * y - c * x) / det,
    ]


def lattice_area(frame, ring):
    """The area inside a closed lon/lat ring in square lattice units, by the shoelace formula."""
    (a, b), (c, d) = frame["to_lattice"]
    points = []
    for lon, lat in ring:
        east, north = lon - frame["origin"][0], lat - frame["origin"][1]
        points.append((round(a * east + b * north), round(c * east + d * north)))
    return (
        abs(sum(x * v - u * y for (x, y), (u, v) in zip(points[:-1], points[1:], strict=True))) / 2
    )


def capture_ground_floor(page, panel, websocket):
    """Places the five areas of FLOOR_PLAN in the stored outline with one mouse drag each and no
    other input; returns the seconds the five drags took."""
    outline = websocket.call("spatial/site")["outline"]["coordinates"][0]
    wait_for_still_map(panel)
    corners = corners_on_screen(panel, outline)
    left, right = min(x for x, _ in corners), max(x for x, _ in corners)
    top, bottom = min(y for _, y in corners), max(y for _, y in corners)

    def at(x, y):
        return left + (right - left) * x / 40, top + (bottom - top) * y / 34

    started = time.monotonic()
    for name, (x1, y1, x2, y2) in FLOOR_PLAN.items():
        start_x, start_y = at(x1, y1)
        # 5 px into the new room: on the wall itself the press would take the last room's handle.
        drag(page, (start_x + 5, start_y + 5), at(x2, y2))
        assert len(wait_for_features(websocket, name)) == 1, f"{name} was not drawn"
        settle(panel)
    return time.monotonic() - started


def capture_five_rooms(websocket, floor_id):
    """Empties the plan, stores a 10.0 by 8.5 m outline and five areas without a shape on the
    floor, and captures them; returns the seconds, the features, each area's neighbours by name and
    the area of each room and of the outline."""
    names = {area["name"]: area["area_id"] for area in websocket.call("config/area_registry/list")}
    shapes = {feature["id"]: None for feature in websocket.call("spatial/geojson")["features"]}
    websocket.call("spatial/area/update_geometries", areas=shapes)
    for name, area_id in names.items():
        if name not in FLOOR_PLAN:
            websocket.call("config/area_registry/delete", area_id=area_id)
    for name in FLOOR_PLAN:
        if name not in names:
            names[name] = websocket.call(
                "config/area_registry/create", name=name, floor_id=floor_id
            )["area_id"]
    frame = websocket.call("spatial/site")["frame"]
    outline = [lon_lat(frame, point) for point in OUTLINE_UNITS]
    websocket.call("spatial/site/update", outline={"type": "Polygon", "coordinates": [outline]})

    with sync_playwright() as playwright:
        page = playwright.chromium.launch().new_page(viewport={"width": 1280, "height": 800})
        panel = open_panel(page)
        seconds = capture_ground_floor(page, panel, websocket)

    features = websocket.call("spatial/geojson")["features"]
    by_id = {area_id: name for name, area_id in names.items()}
    neighbours = {
        name: {
            by_id[other]
            for other in websocket.call("spatial/area/adjacent", area_id=names[name])["area_ids"]
        }
        for name in FLOOR_PLAN
    }
    site = websocket.call("spatial/site")
    areas = [lattice_area(site["frame"], f["geometry"]["coordinates"][0]) for f in features]
    whole = lattice_area(site["frame"], site["outline"]["coordinates"][0])
    return seconds, features, neighbours, areas, whole


def main():
    wait_for_home_assistant()
    token = onboard()
    add_spatial(token)
    websocket = Websocket(token)
    # A home at sea, so the empty plan opens on it and not on the globe with the address search.
    websocket.call("config/core/update", latitude=1.0, longitude=1.0)
    floor = websocket.call("config/floor_registry/create", name="Ground", level=0)
    # Onboarding creates Kitchen and Bedroom.
    areas = {area["name"]: area for area in websocket.call("config/area_registry/list")}
    for name in ("Kitchen", "Bedroom"):
        websocket.call(
            "config/area_registry/update",
            area_id=areas[name]["area_id"],
            floor_id=floor["floor_id"],
        )
    websocket.call("spatial/site/update", bearing_deg=20)

    kitchen, stretched, bedroom, adjacent, (drawn, pulled, pushed, undone), typed = draw_rooms(
        websocket, areas["Kitchen"]["area_id"]
    )
    assert kitchen[0]["properties"]["area_m2"] > 0, kitchen[0]
    print(f"PASS: Kitchen drawn, {kitchen[0]['properties']['area_m2']} m2")
    assert stretched[1] > stretched[0], stretched
    print(f"PASS: Kitchen stretched with no click after drawing it, to {stretched[1]} m2")
    assert len(bedroom) == 1, bedroom
    assert areas["Bedroom"]["area_id"] in adjacent, adjacent
    print("PASS: Bedroom drawn beside Kitchen with no click between, snapped to it")
    assert pulled[0] < drawn[0] and pulled[1] > drawn[1], (drawn, pulled)
    print(f"PASS: shared wall pulled, Bedroom grew to {pulled[1]} m2")
    assert pushed[0] > pulled[0] and pushed[1] < pulled[1], (pulled, pushed)
    print(f"PASS: shared wall pushed, Bedroom shrank to {pushed[1]} m2")
    assert undone == pulled, (pulled, undone)
    print(f"PASS: one Undo restored both rooms, {undone[0]} and {undone[1]} m2")
    width, before_m2, after_m2, shown = typed
    assert after_m2 > before_m2 and abs(shown - width) < 0.05, typed
    print(f"PASS: a typed width of {width} m is stored, Kitchen grew to {after_m2} m2")

    # Onboarding creates Living Room.
    living = areas["Living Room"]["area_id"]
    websocket.call("config/area_registry/update", area_id=living, floor_id=floor["floor_id"])
    # One more to place, so a room is left after Living Room.
    websocket.call("config/area_registry/create", name="Study", floor_id=floor["floor_id"])
    quick, second, held, resting, beside = draw_by_touch(websocket, "Living Room", "Study")
    assert quick[0] > 1e-6 and quick[1] == [], quick
    print("PASS: a quick finger drag moved the map and saved nothing")
    assert second[1] == [], second
    print("PASS: a second finger during the hold saved nothing")
    assert held[0] < 1e-9 and len(held[1]) == 1, held
    held_m2 = held[1][0]["properties"]["area_m2"]
    print(f"PASS: a finger held and dragged saved one room, {held_m2} m2, the map still")
    assert resting[0] < 1e-9 and len(resting[1]) == 1, resting
    print("PASS: with a finger resting on the header a hold and drag saved one room, the map still")
    study, living_after = beside
    assert len(study) == 1, study
    assert living_after[0]["properties"]["area_m2"] == resting[1][0]["properties"]["area_m2"]
    print("PASS: a second hold 10 px outside its wall drew the next room, the first as it was")

    before, discarded, added, room = add_new_room(websocket)
    assert discarded == before, discarded - before
    print("PASS: every room placed, a drawn box discarded left the areas as they were")
    assert len(added - before) == 1 and len(room) == 1, (added - before, room)
    added_m2 = room[0]["properties"]["area_m2"]
    print(f"PASS: Add room made one area with a stored shape, {added_m2} m2")

    seconds, features, neighbours, sizes, whole = capture_five_rooms(websocket, floor["floor_id"])
    assert len(features) == 5, features
    print(f"PASS: five drags and no other input placed five rooms in {seconds:.1f} s")
    assert neighbours == NEIGHBOURS, neighbours
    print("PASS: the five rooms are adjacent where they share a wall")
    assert whole == 400 * 340 and sum(sizes) == whole, (sizes, whole)
    print("PASS: the five rooms add up to the outline, with no gap")


if __name__ == "__main__":
    main()
