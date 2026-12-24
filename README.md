# jiowhere

Built to settle the "so where should we meet?" debate. Add where everyone's coming from, watch the routes find each other across Singapore, and get a station to meet at.

Try it at **[jiowhere.vercel.app](https://jiowhere.vercel.app)**

## How to use it

1. Add your pals. Type an address, postcode or station, or zoom in and click the map to drop a pin.
2. Hit **Find meeting point** and watch the lines spread out along the roads until they meet.
3. Meet at the station it picks, or one of the two other nearby stations if you don't like that one.

You can add as many pals as you need, and share a link so everyone sees the same result.

## How it picks the station

Everyone's line moves along the roads at the same speed. The first spot that all of them reach is the middle, and the nearest open MRT or LRT station to that spot is where you meet.

It only looks at distance by road. It doesn't know about traffic, train times or one-way streets, so the station is fair by distance and not always by travel time.

## Running it yourself

You need a recent version of [Node](https://nodejs.org), and there is nothing to install or build.

```
npm start
```

Then open http://localhost:5173.

Address search uses OneMap, which needs a free account. Set `ONEMAP_EMAIL` and `ONEMAP_PASSWORD` in Vercel, or in a `.env.local` file if you're running it locally. Without them it uses Photon instead.

## Where the map comes from

- [OpenStreetMap](https://www.openstreetmap.org/copyright) for the roads, coastline, water and train lines
- [OneMap](https://www.onemap.gov.sg) by the Singapore Land Authority for the street map when you zoom in, and for address search
- [Photon](https://photon.komoot.io) as the backup address search

The scripts in `tools` rebuild the map data.
