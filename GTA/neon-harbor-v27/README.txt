NEON HARBOR v27 - how to run (no npm install needed)
1. Open this folder in VS Code (the folder that contains server.mjs).
2. Open the terminal and type:   node server.mjs
3. Open Chrome or Edge and go to:   localhost:5173
Phone / tablet: open the same address in the phone browser (the computer and the phone must be on the same Wi-Fi; use the computer's Wi-Fi address with :5173). Touch controls appear by themselves.
Touch controls: left stick = move / steer, drag on the screen = look, FIRE = attack, ENTER = get in / out of a car (also starts a mission when you tap the mission panel), JUMP = jump (hold = handbrake in a car), RUN = run on/off, WPN = switch fist / pistol / bomb, SWAP = change character. Tap the screen to punch.
Controls (keyboard): WASD move, Space jump, Shift run, F enter/exit/steal car or ride a bike, 1 fists / 2 pistol / 3 bomb, C swap character, R respawn.
Characters (C): Man, Sheru Bhai, Female (female.glb, Free Fire female 11 model in v26).
Bikes: a Ducati V4 R, Harley Custom, Sport Bike and Suzuki GSX 750 are parked near the start. Walk up and press F; your character sits on the seat with hands on the bars. The bike leans in turns, the wheels spin, F gets you off. Hitting a wall hard hurts you and a very hard hit throws you off the bike.
Mouse: click the game ONCE to capture the mouse, then just move it to look around (no dragging). Click = attack. Esc releases the mouse.
Camera: third-person view from behind. Mouse wheel zooms out / in. Drag with the mouse or touch to turn the camera.
Ambulance: the white van waits in front of the hospital. Press F (or ENTER on touch) to drive it. The ambulance siren plays while you drive it. When a person dies while you drive, a red cross appears on the minimap at that place and a red beam marks it in the street. Drive slowly (under 13 km/h) next to the red cross to pick the patient up, then drive back to the hospital bay to deliver them (+$150 each). Red crosses stay on the minimap edge when the place is far away. They disappear after 75 seconds. The red crosses show on the minimap only while you drive the ambulance. When you are not driving it, the ambulance drives itself to the dead person: it waits a moment for people in the way, backs away from kerbs and, if it is running late out of your sight, turns up on the street nearby, so it arrives in about 15 - 30 seconds.
Health: the green bar at the bottom left. Die (bomb, being run over, a crash, gunfire ...) and you wake up at the HOSPITAL (REVIVE.hospital in src/main.js).
Busted: while the police hunt you, an officer who reaches you while you walk, stand still or ride slowly arrests you (progress bar). You are then released at the POLICE STATION (REVIVE.station). Run or drive away to break free.
Police: a police car is parked near the start. Walk up to it and press F to steal it: the officer is thrown out of the car, your wanted level goes up and you can drive it (siren flashing).
        Police cars chase you; when close they stop, the officers get out and shoot at you. You can shoot, punch or run them over (3 hits).
        Hitting pedestrians with a car or weapon also raises your wanted level. Stay away from police and it drops on its own.
People: pedestrians walk on the sidewalks and only enter the road to cross at zebra crossings (they wait for traffic, then cross straight over).

Sound: everything is synthesised in the browser (no audio files). Sound starts after your first click or key press. H = car horn, M = mute / unmute.
Traffic: cars keep to one side of the road (CFG.driveOnLeft in src/main.js: false = right, true = left), stop for people and cars, turn at junctions, and parked cars sit at the kerb.
Landmarks: hospital + police station stand on the cleared block west of the main avenue (LOT and placeLandmark in src/main.js).
Two maps (v21): the whole city is copied once. The second copy is joined to the east side of the first one with no gap: the road on the east edge of map 1 meets the road on the west edge of map 2, so you can walk or drive from one map into the other. The second map has the same cars, traffic, police cars, bikes, people, hospital (with an ambulance) and police station. An invisible fence runs around the outer edge of both maps: no person and no vehicle can walk or drive off the map into the blue empty space.
Seam line (v22): the road gap where the two maps meet is filled with a black strip, so the line at the join is black instead of blue sky.
Sheru Bhai animations (v22): Sheru Bhai now uses the new animated model (sheru-walk.glb + sheru-run.glb). He plays a walk animation while walking and a run animation while running (hold Shift).
Sheru Bhai animation fix (v23): the walk and run animations now play the right way: the body faces the way he moves, the legs and arms move in the right direction, he stands still with arms down when idle, and the clip speed matches his real speed so the feet do not slide.
New female character (v24): the Female character is now the new model (female.glb: school jacket, skirt, short hair). She replaces the old female model. She uses her own bone weights, so arms, legs, skirt and hair move with her. Controls and behaviour are the same as before.
New female character, female thief (v25): the Female character is now the female thief model (female.glb: cap, glasses, face mask, dark top, shorts and tall boots). She replaces the v24 female model. The old model was grey because its materials used an old file format (KHR_materials_pbrSpecularGlossiness) that the game engine does not support. The materials are now converted to the standard format, so her textures, colours and cut-out parts show correctly. She starts in a T-pose, so her arms are lowered to her sides for idle, walk, run, punch, pistol and bike poses.
New female character, Free Fire female 11 (v26): the Female character is now the Free Fire female model (female.glb: black dress, bunny ears, headphones and white sandals). She replaces the female thief model. She plays the same walk and run animations as Sheru Bhai (sheru-walk.glb and sheru-run.glb), so she runs with the same leg and arm motion. Controls, bike riding, punch and pistol poses are the same as before.
Crowd from the audience model (v26): the sitting and talking people now come from the linked model (crowd.glb, cut from the 'Audience On Stage' glb). The people who sit play their own sit animation and sit on chairs on the sidewalk (three rows of three chairs near the start in each map). The people who talk play their own talking animation and stand in groups on the sidewalks (two groups in each map). They keep their own clothes, faces and animation from the model. The other pedestrians still walk along the sidewalks as before.
Missions: follow the blue route line on the minimap to the yellow marker, press E to start, X to abandon. Progress is saved in the browser. There are 12 missions: pizza delivery, street race, turf war, ambulance run, runaway driver, the harbor heist, then bike courier (stay on the bike), sprint courier (on foot only), speed trap (hold your speed), cash grab (collect all the bags), lose the heat (shake off the police) and last stand (two waves of enemies). A person punched twice fights back.
Female animations (v27): the Female is now the skinned Meshy model (models/female-run.glb) with her own run clip ("Running") and walk clip ("Walking_Woman" from models/female-walk.glb). Her idle arms hang clear of the dress so both hands are visible (FEMALE_ARM_GAP in src/main.js; bigger = arms further from the body). The old static model (models/female.glb) is only a fallback.

Performance fix (same v27 game, no visual changes):
- The game was doing about 2,000 collision raycasts every frame (city ground, walls, props, cars). Now the walking people and the AI cars check the street in turns (about 7-15 times a second, spread over frames), and your own character and car still update every frame. A still, parked car costs nothing.
- The HUD text is only written to the page when it changes (it was rebuilt every frame before).
- Frustum culling is back on for characters, police cars and the ambulance, so the GPU can skip what is behind the camera. The crowd stops animating when far away.
- Adaptive resolution: the game starts at full quality. Only if the frame rate stays low does the internal resolution step down a little, and it steps back up to full quality when the frame rate is high again. To keep full resolution always, open the browser console and run: neonDebug.setAutoResolution(false)

Gameplay fixes (v28):
- Pedestrians walk smoothly again: the body moves every frame, and only the street checks (kerb, walls, props, ground) run a few times a second. Before, walkers jumped forward about 7 times a second.
- Ambulance: the AI driver can drive again (a parked-car shortcut blocked its throttle, so it never left the hospital bay). It picks up every dead person, brings them back and parks. The AI ambulance no longer kills people: it looks for people from its bumper with a longer reach at speed, and running into a person only slows it down. A player who drives the ambulance can still hurt people.
- People are solid: the player cannot walk through standing or seated people (the player stops about 1 m away), and walkers step around the player and other walkers.
- Sheru Bhai and the Female walk slower (about 2.0 m/s; the Man is 3.2 m/s). Running (Shift) is the same for all three.

UI, settings and fixes (v29):
- Screen blink fixed: the video showed the whole 3D view going blank for 1-3 frames when the automatic resolution changed. Changing the canvas size clears it, and the game was doing that just AFTER drawing a frame. The size change now happens at the START of the next frame, right before the draw. Window resizing uses the same safe path. Adaptive resolution now compares the frame rate with the chosen FPS limit, so a 30 FPS limit is not treated as a slow device.
- The visible game name is now "GTA" (page title, loading screen, HUD). The "Tip: hit people..." line is removed from the HUD; wanted stars still show.
- Settings button (gear) in the top-right corner opens the Settings panel. Everything is saved on the device (browser storage key gta_settings_v3 in v32; old saved settings start fresh once).
  Graphics Quality: Low / Medium / High / Ultra are presets (High = the same look as v28; Ultra turns on all effects).
  Resolution: 50% / 75% / 100%. 100% keeps the automatic step-down on slow devices; 50% and 75% stay fixed.
  FPS Limit: 30 / 60 / 90 / 120. V-Sync On applies the FPS limit and keeps the game clock on the same rhythm; V-Sync Off removes the cap (a browser tab is always tied to the screen refresh, so Off cannot exceed the display refresh rate).
  Shadows: Off / Low / High (shadow map size and softness; Off skips the shadow pass).
  Anti-Aliasing: Off / FXAA. FXAA turns edge smoothing on; changing it rebuilds the WebGL renderer once (short pause).
  Texture Quality: Low / Medium / High (anisotropic filtering 1x / 2x / up to 8x; sharper road and wall textures at an angle).
  View Distance: Near / Medium / Far (fog distance and camera far plane; Medium = v28).
  Ambient Occlusion: Off / On. On adds a soft overhead shadow light that darkens contact areas (under cars, people, awnings) and lowers the sky fill light a little.
  Reflections: Off / Low / High (sky + ground environment map on shiny paint, glass and metal; Off = v28 look).
  Motion Blur: Off / On (blends the previous frame with the current one when the camera moves; no ghosting after respawn).
  V-Sync: Off / On (see FPS Limit above).
  Sensitivity: 0 - 100% (mouse and touch look speed; 100% = v28 speed).
  Enter fullscreen / Exit fullscreen button. Browsers block fullscreen without a user action, so the page also enters fullscreen by itself on the first click, tap or key press. iPhone Safari has no fullscreen for web pages; the button shows "Fullscreen not supported" there.
- Mobile: the mission info box (money, level, next mission, GPS) now sits in the top-right corner, below the settings button. The camera zoom has two round buttons (hold + to zoom in, hold - to zoom out) on the right side, above the action buttons. Mouse wheel zoom on desktop is unchanged. On narrow phones the mission box and HUD text are made smaller so they do not overlap.

Faster loading (v30):
- All model files now start downloading at the same time. Before, the 10 cars waited first, and the four big bike files waited until the whole city was built; together that added many seconds.
- The four motorbike files (about 45% of all model data, 57 MB) no longer hold up the loading screen. They keep downloading in the background. Once the game is open, each bike parks at its usual spot near the start (one every 0.4 s or so, as its file arrives). Everything else (city, people, cars, police, hospital, ambulance, animations) is ready before the loading screen goes away.
- The loading bar now shows the progress of ALL files together (one steady bar; it no longer restarts at 0% for every file). The loading text shows real steps: Loading city, Building the city, Getting the city ready.
- The page starts fetching the game code at once (preload hints in index.html).
- Repeat visits use a new file sw.js (service worker). After the first visit, models and libraries are kept on the device and open almost at once; the page and /src/ code are still checked online first, so a new upload shows at once. This needs HTTPS (Render gives HTTPS). If you replace model files with new ones, change CACHE_VERSION at the top of sw.js (for example gta-load-v31) so old copies are cleared.
- Note for hosting: upload the whole folder including the new sw.js. The game also works without it; repeat visits are then just as slow as before.

Look, phone speed and seated people (v31 - the look changes below are reverted in v32):
- People sitting on a chair can no longer be pushed or moved. When you walk into a seated person, YOU are pushed back instead (the person and the chair are solid). Cars cannot shift seated people either. (A seated person can still be shot or hit by a fast car; then they stand up and fall, as before.)
- Better look by default on laptop and phone: a soft sky gradient with a sun glow (replaces the flat blue sky; the fog takes the horizon colour so far buildings fade into the sky), slightly brighter colours with more contrast, sky reflections on car paint and glass (Reflections = Low by default), sharper road and wall textures (anisotropic filtering up to 16x), and on a laptop the default view distance is now Far.
- The settings storage key is now gta_settings_v2, so a device that used v29/v30 once starts with these new defaults (High preset). Saved settings from v31 on are kept as before. On a phone the High preset keeps the Medium view distance.
- Phone speed while playing: the render sharpness cap on phones is now 1.25 (was 1.5) and the automatic step-down is faster: it checks every 0.6 s and reacts to the first slow moment, and it can go down to 50% of the resolution (was 60%, and needed 2 slow seconds). The shadow map on a phone is redrawn every second frame only (same look, about half the shadow work). The step-up back to full sharpness is slower on a phone, so it does not jump up and down. The Ultra preset (Ambient Occlusion, High reflections, Motion Blur) stays available for strong devices.

Phone speed and earlier look restored (v32):
- The v31 look changes are removed: the sky is the earlier flat blue again, the old brightness, no sky reflections by default (Reflections = Off), road and wall textures are filtered like before (up to 8x on laptop), and a laptop again starts with the High preset and the Medium view distance. A laptop looks and plays as in v30.
- A phone now starts with the Medium preset: Resolution 75%, Shadows Low, Anti-Aliasing Off, Textures Medium, View Medium, Reflections Off, Motion Blur Off. You can still choose High or Ultra in the Settings panel if your phone is strong.
- Phone drawing cost: the render sharpness cap on phones is now 1.0 (was 1.5 in v30, 1.25 in v31). Phone screens have about 3x pixels per side, so this is about 9x fewer pixels to draw every frame. Anti-Aliasing Off on a phone also removes the 4x edge smoothing pass.
- Phone shadow map: Low uses 512, High uses 1024, and the shadow map is redrawn every third frame only.
- Automatic resolution on a phone now starts from the chosen Resolution (50/75/100) and steps down by 20% every 0.5 slow seconds, down to 45% of that. Four frames after each change are skipped so a size change does not count as a slow moment. It steps back up only after 5 fast seconds.
- People far from the player (more than 70 m) are not moved or animated on a phone (they are too far to see clearly).
- Texture filtering on a phone is capped at 4x (laptop 8x).
- People sitting on a chair still cannot be pushed or moved (v31 fix stays).
- The settings storage key is now gta_settings_v3, so every device starts once with these defaults.
