# jiowhere

Add where each friend is in Singapore. Lines spread out from everyone along the roads until they meet, and the MRT or LRT station nearest that spot is the suggestion.

```
npm start    # http://localhost:5173
npm test
```

No build step and no dependencies: any static host can serve the folder.

## How it picks

1. From each friend, a line spreads along every road at the same speed (Dijkstra's algorithm on road distance).
2. The meeting spot is the first point that **everyone's** lines have reached. For two friends, that is where they first touch. For more, it is the point whose furthest friend is as near as possible.
3. The shortest road route from each friend to that spot is highlighted.
4. The open MRT or LRT station closest to the spot in a straight line is suggested, with the next two as alternatives.

Roads are treated as two-way. Travel time, traffic and train routes are not considered.

## Data

- **Roads, water, stations, lines, coastline:** OpenStreetMap (ODbL), baked into `js/roads.bin` and `js/data.js`. Unopened stations are left out.
- **Street detail when zoomed in:** [OneMap](https://www.onemap.gov.sg) tiles, loaded from the Singapore Land Authority only at close zoom. Its credit must stay visible while they show.
- **Address search:** [OneMap](https://www.onemap.gov.sg/apidocs/), through `api/places.js`. OneMap needs a free account: set `ONEMAP_EMAIL` and `ONEMAP_PASSWORD` as environment variables in Vercel, then redeploy. To use it locally, put the same two in a `.env.local` file, which git ignores. Until then, and whenever OneMap is down, the site uses [Photon](https://photon.komoot.io).
- Friends are saved only in the browser's local storage.

To refresh the map, save these [Overpass](https://overpass-turbo.eu) queries as JSON, then run the two build scripts. After a new station opens, also check the `ROUTES` table in `tools/build-data.mjs` for route ids and skipped station codes.

```
rail:  [out:json];relation["route"~"^(subway|light_rail)$"](1.22,103.6,1.46,104.05);out body;>;out body qt;
coast: [out:json];way["natural"="coastline"](1.19,103.6,1.475,104.09);out geom;

east:  [out:json];(way["railway"~"^(subway|construction)$"](1.305,103.935,1.34,103.97);node["railway"="stop"](1.305,103.935,1.34,103.97););out body geom;
sentosa: [out:json];relation["route"="monorail"](1.24,103.8,1.27,103.84);out body geom;
lrt:   [out:json];relation["type"="route"]["name"~"LRT"](1.33,103.73,1.43,103.93);out body;>;out body qt;

The rest start with: [out:json][timeout:60];area["ISO3166-1"="SG"][admin_level=2]->.a;
water: (way(area.a)["natural"="water"];relation(area.a)["natural"="water"];way(area.a)["waterway"~"^(river|canal)$"];);out body geom qt;
major: way(area.a)["highway"~"^(motorway|trunk|primary|secondary|tertiary)(_link)?$"];out body geom qt;
minor: way(area.a)["highway"~"^(residential|unclassified|living_street)$"];out body geom qt;
air:   way(area.a)["aeroway"~"^(runway|taxiway)$"];out body geom qt;
```

```
node tools/build-data.mjs rail.json coast.json water.json lrt.json east.json air.json sentosa.json
node tools/build-roads.mjs major.json minor.json
```
