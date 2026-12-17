# Data flow

How content, state and assets move through the app. There is no server of its own and no global store,
so everything below is a module import, React state, or a browser API. The exception is the optional
Supabase visitor log (section 10).

## 1. Content: `src/data` → both sites

```mermaid
graph LR
    subgraph data["src/data (plain TS modules)"]
        P[profile.ts]
        PR[projects.ts]
        E[experience.ts]
        EV[events.ts]
        S[security.ts]
    end
    E --> S
    PR --> S
    IMG[("src/assets/*.png|jpg")] -->|"import → hashed URL"| PR
    IMG --> EV

    P --> About["classic About/Contact"]
    P --> AboutApp & ContactApp & Term
    PR --> Carousel["classic ProjectCarousel / AllProjects"]
    PR --> ProjectsApp & Term
    E --> ExpSec["classic Experience"] & ExperienceApp & Term
    EV --> Comm["classic Community"] & CommunityApp & Term
    S --> AboutApp & Term
    S -->|"isSecurityHighlight()"| ExperienceApp & ProjectsApp

    Term["terminal/commands.ts"]
```

- Content is **static at build time**. Changing it means editing a `.ts` file and rebuilding.
- Images are **imported** (`import sprout from "@/assets/projects/sprout.jpg"`), so Vite copies them to
  `dist/assets/` with a content hash and the import evaluates to that URL string.
- `security.ts` doesn't hold its own copy of anything: it **looks up** entries in `experience.ts` and
  `projects.ts` by exact `role`+`company` or `title`. Rename a source entry and its highlight silently
  disappears. `retroMode.test.ts` asserts the current list to catch that.
- `projects[].featured` decides the classic homepage carousel; `category` groups `/projects`.

## 2. Retro mode decision

```mermaid
graph TD
    URL["?mode=2d|3d"] --> F[forced]
    LS["localStorage 'retro-mode'"] --> F
    MQ2["matchMedia prefers-reduced-motion"] --> RM[reducedMotion]
    GL["hasWebGL() probe, cached"] --> W[webgl]
    FAIL["scene error / context lost"] -->|reportWebglFailure| W
    F & RM & W --> D["decideRetroMode()"]
    D --> MODE{"mode"}
    MODE -->|3d| Scene[RetroScene]
    MODE -->|2d| Flat["Desktop mode=2d"]
    BTN["'2D mode' / '3D view' buttons<br/>2D corner × / Esc"] -->|"chooseMode: setForced + save"| F
    MQ1["matchMedia (max-width:899px),(max-height:599px)"] --> FS[flatScreen]
    FS --> Scene
    Scene -->|"active && flatScreen"| Full["full-screen Desktop mode=2d over the canvas"]
    Scene -->|"active && !flatScreen"| Glass["Desktop mode=3d on the glass"]
```

The URL parameter wins over the saved choice. Viewport size doesn't choose the mode any more; it only
decides, inside the 3D scene, where the zoomed-in desktop appears. That media query is live: rotating a
tablet across 900×600 while zoomed in swaps between the glass and the full-screen desktop.

## 3. 3D scene state

```mermaid
graph LR
    Click["click computer / Turn on"] --> Z["zoomed=true"]
    Off["Power off / Esc / taskbar"] --> Z0["zoomed=false, active=false"]
    Z --> CR["CameraRig effect<br/>(refs: phase, goal, returnTo)"]
    Z0 --> CR
    CR -->|useFrame tween| CAM["camera.position<br/>controls.target"]
    CR -->|onSettled| A["active"]
    A --> SS["ScreenSlot pointerEvents"]
    A --> DT["Desktop: inert, focus"]
    A --> LED["LED colour/emissive"]
    A --> PL["screen glow intensity<br/>(rectAreaLight + pointLight)"]
    Z --> HUD["HUD buttons"]
    SW["'Lights' HUD switch"] --> L["lightsOn"]
    L --> RL["ROOM_LIGHTING.dark / .lit<br/>light intensities, environment, halo"]
    L --> BG[".retro-page--lit<br/>CSS background"]
```

Data only flows **down** as props and **up** through callbacks (`onSettled`, `onPowerOff`,
`navigate`, `onSwitchTo2d`, `onFailure`). There is no shared store.

## 4. Desktop state

```mermaid
graph TD
    Icon["icon click"] -->|"openApp(id)"| D["Desktop"]
    Term["terminal 'open x'"] -->|DesktopContext.openApp| D
    TB["taskbar button"] -->|"dispatch focus + requestFocus"| D
    Win["Window: close / focus / drag end"] --> D
    D -->|"dispatch(action)"| R["desktopReducer (pure)"]
    R --> ST["{ windows: [{id,x,y,z}], nextZ }"]
    ST --> Render["render windows (z-index = z), taskbar"]
    D -->|"focusRequests[id]++"| WF["Window effect → focus [data-autofocus]"]
```

- **Open** an already-open window = **focus** it (no duplicates).
- New windows **cascade** (6 slots, 26 px apart) from (132, 20).
- **Z-order** is a monotonically increasing counter: focusing gives a window `nextZ`.
- The reducer is pure and has unit tests (`desktopState.test.ts`).

## 5. Terminal command flow

```text
input string ──► runCommand(input, history)            (pure, terminal/commands.ts)
                   │  split → alias → handler
                   ▼
                { lines: TerminalLine[], action?: open | clear | exit, followUp?: () => Promise<TerminalLine[]> }
                   │
TerminalApp ◄──────┘
   ├─ append prompt line + output lines (capped at 400)
   ├─ followUp? → await it → append its lines (skipped if the window closed; a rejection prints an error line)
   └─ execute action via DesktopContext: openApp / closeApp("terminal")
```

Keeping the interpreter pure means it's tested without rendering anything (`commands.test.ts`). Async
commands (`who_was_here`) return a loading line plus a `followUp`; `runCommand` never calls it. The prompt
stays usable while it runs, like a slow command in a real shell.

## 6. Navigation across the React-root boundary

```text
Retro.tsx  (inside <BrowserRouter>) ── useNavigate() ──► navigate
   └─ RetroScene (prop) ── ScreenSlot (prop) ── drei Html: NEW React root (no router context!)
         └─ Desktop (prop) ── DesktopContext.navigate   (currently no caller)
```

If an app inside the desktop called `useNavigate()` directly, it would throw in 3D mode. Use `useDesktopContext().navigate`.
Nothing on the desktop or HUD links away from `/` any more (the "Classic site" icon, HUD button,
terminal command and Projects-app link were removed); the plumbing stays for future links.

## 7. Classic-site flows (summary)

| Flow | Path |
|---|---|
| Dark mode | `Navbar` `isDark` state → toggles `.dark` on `<html>` → CSS variables + Tailwind `dark:` variants; `CursorEffect` watches the class with a `MutationObserver`. Not persisted. |
| Section navigation | navbar buttons → `document.getElementById(id).scrollIntoView({behavior:"smooth"})` |
| Project carousel | wheel/touch deltas accumulate in refs → `goTo(i)` (700 ms lock) → `current` state → Framer Motion animates CSS 3D card transforms; click front card → `ProjectDetailDialog` |
| Contact postcard | form state → `sendMessage({name,email,message})` ([src/lib/sendMessage.ts](../src/lib/sendMessage.ts)) → `emailjs.send(serviceId, templateId, params, publicKey)` → EmailJS servers send the mail. The retro Contact app's form uses the same helper. |

## 8. Browser storage and URL

| Key | Where | Written by | Read by |
|---|---|---|---|
| `localStorage["retro-mode"]` = `"2d"`/`"3d"` | browser | `chooseMode` (HUD/taskbar buttons) | `useRetroMode` on load |
| `?mode=2d` / `?mode=3d` | URL | you (for testing/sharing) | `useRetroMode` on load |
| `localStorage["linhos.visitor-id"]` = random UUID | browser | `resolveIdentity` (first tracked load) | tracker, `fetchVisitorStats` ("you"), `signGuestbook` |
| `localStorage["linhos.session"]` = `{ id, lastActivity }` | browser | `resolveIdentity` (load + activity, ≤ 1×/min) | `resolveIdentity` (30-min visit rule) |

Nothing else is persisted: dark mode, open windows and terminal history reset on reload. No cookies are set.

## 9. Assets: file → screen

```mermaid
graph LR
    A["src/assets/x.png"] -->|"import in TS"| V["Vite: hash + copy<br/>dist/assets/x-HASH.png"]
    V --> U["URL string in JS"] --> IMG["img element src"] --> B["browser fetch + decode"]
    C["code (NightCity)"] -->|"canvas 2D drawing"| CT["CanvasTexture"] -->|upload| GPU
    G["code (ProceduralComputer)"] -->|"BufferGeometry"| GPU
    PUB["public/robots.txt etc."] -->|"copied as-is"| ROOT["dist/"]
```

No 3D asset files are fetched today; all 3D content is generated from code at runtime. Image
assets are used only by the DOM (classic site and desktop apps).

## 10. Visitor analytics (Supabase)

```mermaid
graph TD
    Main["main.tsx: startVisitorTracking()"] --> Block{"configured? prod or TRACK_IN_DEV?<br/>no DNT/GPC? not webdriver? storage ok?"}
    Block -->|no| Off["status = reason (no requests)"]
    Block -->|yes, at idle time| RI["resolveIdentity(localStorage, now)<br/>reuse session if idle ≤ 30 min"]
    Act["pointerdown / keydown / wheel / scroll / tab visible<br/>(checked ≤ 1×/min)"] --> RI
    RI -->|"page load, or newSession"| TV["callRpc('track_visit', ids)"]
    TV --> DB[("private.visitors / private.sessions<br/>upsert by primary key")]
    Cmd["terminal: who_was_here"] --> FS["fetchVisitorStats()<br/>callRpc('get_visitor_stats', own id)"]
    FS --> DB
    FS --> Parse["parseVisitorStats (validate)"] --> Fmt["formatVisitorStats → TerminalLine[]"]
```

- Each page load reports; the database turns a repeated session ID into `page_loads + 1`, so refreshes and
  extra tabs never add visits. Activity only reports when it *starts* a new visit (after 30 idle minutes).
- Every arrow into the database goes through `callRpc` (8 s timeout, never throws). Failures change the
  tracker's status or the terminal's message; nothing else on the page notices.
- Details, definitions and the security model: [BACKEND.md](BACKEND.md).
