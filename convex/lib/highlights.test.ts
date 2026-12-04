import { describe, expect, it } from "vitest";
import { extractHighlight, trustedForHighlights } from "./highlights";

const ld = (o: unknown) => `<html><head><script type="application/ld+json">${JSON.stringify(o)}</script></head><body>hi</body></html>`;

describe("highlights", () => {
  it("reads a flight", () => {
    const h = extractHighlight(
      ld({
        "@context": "http://schema.org",
        "@type": "FlightReservation",
        reservationNumber: "RXJ34P",
        reservationFor: {
          "@type": "Flight",
          flightNumber: "117",
          airline: { "@type": "Airline", name: "British Airways", iataCode: "BA" },
          departureAirport: { "@type": "Airport", name: "Heathrow", iataCode: "LHR" },
          departureTime: "2026-12-09T09:40:00+00:00",
          arrivalAirport: { "@type": "Airport", name: "JFK", iataCode: "JFK" },
          arrivalTime: "2026-12-09T12:55:00-05:00",
        },
        modifyReservationUrl: "https://ba.example/manage",
      }),
    );
    expect(h).toMatchObject({ type: "flight", title: "BA 117 · LHR → JFK", code: "RXJ34P", provider: "British Airways", url: "https://ba.example/manage" });
    expect(h?.start).toBe(Date.parse("2026-12-09T09:40:00+00:00"));
  });

  it("reads parcels, orders and stays, and finds them inside @graph", () => {
    expect(extractHighlight(ld({ "@type": "ParcelDelivery", trackingNumber: "1Z999", carrier: { name: "UPS" }, deliveryStatus: { "@type": "OrderStatus", name: "http://schema.org/OrderInTransit" }, expectedArrivalUntil: "2026-12-06", trackingUrl: "https://ups.example/t" }))).toMatchObject({
      type: "parcel",
      code: "1Z999",
      detail: "Order In Transit · UPS",
      url: "https://ups.example/t",
    });
    expect(extractHighlight(ld({ "@graph": [{ "@type": "Organization" }, { "@type": "Order", orderNumber: "88-1204", merchant: { name: "Brightside" }, price: "84.00", priceCurrency: "USD" }] }))).toMatchObject({ type: "order", title: "Order from Brightside", code: "88-1204", detail: "USD 84.00" });
    expect(extractHighlight(ld({ "@type": "LodgingReservation", reservationNumber: "H-1", reservationFor: { "@type": "LodgingBusiness", name: "Hotel Ammonite", address: { addressLocality: "Lisbon" } }, checkinDate: "2026-12-10", checkoutDate: "2026-12-12", numAdults: 2 }))).toMatchObject({ type: "stay", title: "Hotel Ammonite", detail: "2 guests" });
  });

  it("ignores links that aren't https and junk blocks", () => {
    expect(extractHighlight(ld({ "@type": "ParcelDelivery", trackingNumber: "X", trackingUrl: "javascript:alert(1)" }))?.url).toBeUndefined();
    expect(extractHighlight('<script type="application/ld+json">{not json</script>')).toBeNull();
    expect(extractHighlight("<p>no data</p>")).toBeNull();
  });

  it("only trusts authenticated senders", () => {
    expect(trustedForHighlights({ dkim: "pass" })).toBe(true);
    expect(trustedForHighlights({ spf: "pass", dmarc: "fail" })).toBe(false);
    expect(trustedForHighlights({ spf: "fail", dkim: "fail" })).toBe(false);
    expect(trustedForHighlights(undefined)).toBe(false);
  });
});
