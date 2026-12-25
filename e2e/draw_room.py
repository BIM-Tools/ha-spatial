"""Smoke test: rooms drawn, a wall moved, a width typed, a room added, in a fresh Home Assistant."""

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


def settle(panel):
    """Waits until the save has settled and the map stands still: a press before does nothing."""
    expect(panel.get_by_role("button", name="Undo")).to_be_enabled()
    panel.evaluate(
        """(panel) => new Promise((done) =>
            panel._map.isMoving() ? panel._map.once("moveend", done) : done())"""
    )


def right_wall_on_screen(panel, websocket, name):
    """Page pixels of the middle of the room's wall furthest right on the screen."""
    ring = features_named(websocket, name)[0]["geometry"]["coordinates"][0]
    top, bottom = sorted(corners_on_screen(panel, ring), key=lambda corner: -corner[0])[:2]
    return (top[0] + bottom[0]) / 2, (top[1] + bottom[1]) / 2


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


def draw_by_touch(websocket, name):
    """On a phone, four times from the same empty spot: a quick drag, a hold that a second finger
    joins, a hold and drag, and after an undo one with a finger resting on the header; returns for
    each how far the map moved and the features."""
    with sync_playwright() as playwright:
        context = playwright.chromium.launch().new_context(
            viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True
        )
        page = context.new_page()
        panel = open_panel(page)
        panel.get_by_role("button", name=name, exact=True).click()
        # Until the floor is framed.
        page.wait_for_timeout(2000)
        # Out far enough for empty floor beside the rooms.
        panel.evaluate("(panel) => panel._map.jumpTo({ zoom: panel._map.getZoom() - 1 })")
        fingers = Fingers(page)
        box = panel.locator("#map").bounding_box()
        start = (box["x"] + 60, box["y"] + box["height"] - 260)
        end = (start[0] + 120, start[1] + 90)

        def centre():
            return panel.evaluate("(panel) => panel._map.getCenter().toArray()")

        def gesture(hold_ms=0, second_finger=False, resting=False):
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

        quick = gesture()
        # Back where it was, so the next two start on empty floor too.
        go_home()
        second, held = gesture(hold_ms=400, second_finger=True), gesture(hold_ms=350)
        panel.get_by_role("button", name="Undo").click()
        deadline = time.monotonic() + 10
        while features_named(websocket, name) and time.monotonic() < deadline:
            time.sleep(0.5)
        assert not features_named(websocket, name), "Undo left the room"
        go_home()
        return quick, second, held, gesture(hold_ms=350, resting=True)


def empty_floor(panel, websocket):
    """Zooms out and returns page pixels of a spot right of every room."""
    # Until the floor is framed.
    settle_map = """(panel) => new Promise((done) =>
        panel._map.isMoving() ? panel._map.once("moveend", done) : done())"""
    panel.page.wait_for_timeout(2000)
    panel.evaluate("(panel) => panel._map.jumpTo({ zoom: panel._map.getZoom() - 1 })")
    panel.evaluate(settle_map)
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
    """Draws Kitchen, then Bedroom from 5 px right of Kitchen's top right corner without a click
    between, moves their shared wall, then types Kitchen's width; returns Kitchen, Bedroom,
    Kitchen's neighbours then, the areas of the wall moves and what the typed width gave."""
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
        settle(panel)
        corner_x, corner_y = top_right_on_screen(panel, kitchen[0]["geometry"]["coordinates"][0])
        drag(page, (corner_x + 5, corner_y), (corner_x + 155, corner_y + 150))
        bedroom = wait_for_features(websocket, "Bedroom")
        # Before the wall moves, which the last undo only takes back in part.
        adjacent = websocket.call("spatial/area/adjacent", area_id=kitchen_id)["area_ids"]
        moves = move_shared_wall(page, panel, websocket)
        return kitchen, bedroom, adjacent, moves, type_width(panel, websocket, "Kitchen", 0.5)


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

    kitchen, bedroom, adjacent, (drawn, pulled, pushed, undone), typed = draw_rooms(
        websocket, areas["Kitchen"]["area_id"]
    )
    assert kitchen[0]["properties"]["area_m2"] > 0, kitchen[0]
    print(f"PASS: Kitchen drawn, {kitchen[0]['properties']['area_m2']} m2")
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
    quick, second, held, resting = draw_by_touch(websocket, "Living Room")
    assert quick[0] > 1e-6 and quick[1] == [], quick
    print("PASS: a quick finger drag moved the map and saved nothing")
    assert second[1] == [], second
    print("PASS: a second finger during the hold saved nothing")
    assert held[0] < 1e-9 and len(held[1]) == 1, held
    held_m2 = held[1][0]["properties"]["area_m2"]
    print(f"PASS: a finger held and dragged saved one room, {held_m2} m2, the map still")
    assert resting[0] < 1e-9 and len(resting[1]) == 1, resting
    print("PASS: with a finger resting on the header a hold and drag saved one room, the map still")

    before, discarded, added, room = add_new_room(websocket)
    assert discarded == before, discarded - before
    print("PASS: every room placed, a drawn box discarded left the areas as they were")
    assert len(added - before) == 1 and len(room) == 1, (added - before, room)
    added_m2 = room[0]["properties"]["area_m2"]
    print(f"PASS: Add room made one area with a stored shape, {added_m2} m2")


if __name__ == "__main__":
    main()
