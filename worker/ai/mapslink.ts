/**
 * Google Maps link built from data we are allowed to keep: a place ID
 * (explicitly exempt from Places storage limits) plus our own store name.
 *
 * This is the official cross-platform Maps URL form
 * (https://developers.google.com/maps/documentation/urls/get-started,
 * recommended "query=PLACE_NAME&query_place_id=PLACE_ID"). Maps URLs need
 * no API key and no attribution obligations of their own; nothing is
 * stored for them. Whether the UI must additionally label the destination
 * as Google Maps is a legal judgment still pending — flagged, not claimed.
 */
export function mapsUrlForPlace(placeId: string, ourStoreName: string): string {
  const params = new URLSearchParams({
    api: '1',
    query: ourStoreName,
    query_place_id: placeId,
  })
  return `https://www.google.com/maps/search/?${params.toString()}`
}
