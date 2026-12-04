// Highlights: the structured data airlines, hotels, shops and couriers already embed in their mail (schema.org JSON-LD),
// turned into a card and a row chip. Only trusted when the sender is authenticated, so a spoofed "flight" can't show.

export type HighlightType = "flight" | "train" | "bus" | "car" | "stay" | "event" | "parcel" | "order";
export type Highlight = {
  type: HighlightType;
  title: string; // "BA 117 London → New York", "Hotel Ammonite", "Order from Brightside"
  start?: number;
  end?: number;
  place?: string; // origin → destination, address or venue
  code?: string; // confirmation, tracking or order number
  codeLabel?: string;
  detail?: string; // seat, status, total, guests
  url?: string; // manage / track link (https only)
  provider?: string;
};

type Obj = Record<string, unknown>;
const str = (x: unknown): string | undefined => (typeof x === "string" && x.trim() ? x.trim() : typeof x === "number" ? String(x) : undefined);
const obj = (x: unknown): Obj | undefined => (x && typeof x === "object" && !Array.isArray(x) ? (x as Obj) : undefined);
const name = (x: unknown): string | undefined => str(x) ?? str(obj(x)?.name);
const time = (x: unknown): number | undefined => {
  const s = str(x);
  const t = s ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? t : undefined;
};
const https = (x: unknown): string | undefined => {
  const s = str(x) ?? str(obj(x)?.url) ?? str(obj(x)?.target);
  return s && /^https:\/\/[^\s"<>]+$/i.test(s) ? s : undefined;
};
const typeOf = (o: Obj): string => {
  const t = o["@type"];
  return (Array.isArray(t) ? String(t[0]) : String(t ?? "")).replace(/^https?:\/\/schema\.org\//, "");
};
const place = (x: unknown): string | undefined => {
  const o = obj(x);
  if (!o) return str(x);
  const code = str(o.iataCode);
  const n = str(o.name);
  const city = str(obj(o.address)?.addressLocality);
  return code && city ? `${city} (${code})` : (code ?? n ?? city ?? str(obj(o.address)?.streetAddress));
};
const money = (o: Obj | undefined): string | undefined => {
  if (!o) return undefined;
  const v = str(o.price) ?? str(o.totalPrice) ?? str(obj(o.totalPrice)?.price);
  const c = str(o.priceCurrency) ?? str(obj(o.totalPrice)?.priceCurrency);
  return v ? `${c ? `${c} ` : ""}${v}` : undefined;
};

/** Every JSON-LD object in the HTML, flattening arrays and @graph. */
export function jsonLdObjects(html: string): Obj[] {
  const out: Obj[] = [];
  const re = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && out.length < 20) {
    try {
      const walk = (v: unknown) => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (obj(v)) {
          const o = v as Obj;
          if (Array.isArray(o["@graph"])) (o["@graph"] as unknown[]).forEach(walk);
          else out.push(o);
        }
      };
      walk(JSON.parse(m[1].replace(/&quot;/g, '"').trim()));
    } catch {
      /* malformed block: skip it */
    }
  }
  return out;
}

function fromReservation(o: Obj): Highlight | null {
  const t = typeOf(o);
  const r = obj(o.reservationFor) ?? {};
  const code = str(o.reservationNumber);
  const url = https(o.modifyReservationUrl) ?? https(o.url) ?? https(obj(o.potentialAction)?.target);
  const provider = name(o.provider) ?? name(r.provider) ?? name(r.airline) ?? name(o.broker);
  if (t === "FlightReservation") {
    const airline = obj(r.airline);
    const flight = [str(airline?.iataCode), str(r.flightNumber)].filter(Boolean).join(" ");
    const from = place(r.departureAirport);
    const to = place(r.arrivalAirport);
    const seat = str(obj(o.reservedTicket)?.ticketedSeat && obj(obj(o.reservedTicket)?.ticketedSeat)?.seatNumber) ?? str(o.airplaneSeat);
    return {
      type: "flight",
      title: [flight || "Flight", from && to ? `${from} → ${to}` : (to ?? from)].filter(Boolean).join(" · "),
      start: time(r.departureTime),
      end: time(r.arrivalTime),
      place: from && to ? `${from} → ${to}` : undefined,
      code,
      codeLabel: "Confirmation",
      detail: seat ? `Seat ${seat}` : undefined,
      url,
      provider: name(airline) ?? provider,
    };
  }
  if (t === "TrainReservation" || t === "BusReservation") {
    const from = place(r.departureStation ?? r.departureBusStop);
    const to = place(r.arrivalStation ?? r.arrivalBusStop);
    return { type: t === "TrainReservation" ? "train" : "bus", title: [str(r.trainNumber ?? r.busNumber) ?? (t === "TrainReservation" ? "Train" : "Bus"), from && to ? `${from} → ${to}` : undefined].filter(Boolean).join(" · "), start: time(r.departureTime), end: time(r.arrivalTime), place: from && to ? `${from} → ${to}` : undefined, code, codeLabel: "Confirmation", url, provider };
  }
  if (t === "LodgingReservation") {
    const guests = str(o.numAdults);
    return { type: "stay", title: name(r) ?? "Hotel stay", start: time(o.checkinTime ?? o.checkinDate), end: time(o.checkoutTime ?? o.checkoutDate), place: place(r), code, codeLabel: "Confirmation", detail: guests ? `${guests} guest${guests === "1" ? "" : "s"}` : undefined, url, provider };
  }
  if (t === "RentalCarReservation") {
    return { type: "car", title: name(r) ?? name(obj(r.rentalCompany)) ?? "Rental car", start: time(o.pickupTime), end: time(o.dropoffTime), place: place(o.pickupLocation), code, codeLabel: "Confirmation", url, provider: name(r.rentalCompany) ?? provider };
  }
  if (t === "EventReservation" || t === "FoodEstablishmentReservation") {
    return { type: "event", title: name(r) ?? "Reservation", start: time(r.startDate ?? o.startTime), end: time(r.endDate), place: place(r.location ?? r), code, codeLabel: "Reservation", url, provider };
  }
  return null;
}

function fromOther(o: Obj): Highlight | null {
  const t = typeOf(o);
  if (t === "ParcelDelivery") {
    const item = name(obj(o.itemShipped)) ?? name(obj(obj(o.partOfOrder)?.orderedItem));
    const status = str(obj(o.deliveryStatus)?.name) ?? str(o.deliveryStatus);
    const carrier = name(o.carrier) ?? name(o.provider);
    const window = time(o.expectedArrivalUntil);
    return {
      type: "parcel",
      title: item ? `Parcel: ${item}` : `Parcel${carrier ? ` via ${carrier}` : ""}`,
      start: time(o.expectedArrivalFrom),
      end: window,
      code: str(o.trackingNumber),
      codeLabel: "Tracking",
      detail: [status?.replace(/^https?:\/\/schema\.org\//, "").replace(/([a-z])([A-Z])/g, "$1 $2"), carrier].filter(Boolean).join(" · ") || undefined,
      url: https(o.trackingUrl) ?? https(obj(o.potentialAction)?.target),
      provider: carrier,
    };
  }
  if (t === "Order") {
    const seller = name(o.merchant) ?? name(o.seller);
    const offers = Array.isArray(o.acceptedOffer) ? (o.acceptedOffer as unknown[]) : o.acceptedOffer ? [o.acceptedOffer] : [];
    const first = name(obj(obj(offers[0])?.itemOffered));
    return {
      type: "order",
      title: seller ? `Order from ${seller}` : "Order",
      start: time(o.orderDate),
      code: str(o.orderNumber),
      codeLabel: "Order",
      detail: [money(o) ?? money(obj(o.priceSpecification)), first && offers.length > 1 ? `${first} +${offers.length - 1}` : first].filter(Boolean).join(" · ") || undefined,
      url: https(o.url) ?? https(obj(o.potentialAction)?.target),
      provider: seller,
    };
  }
  return null;
}

/** The first supported highlight in the mail, or null. */
export function extractHighlight(html: string): Highlight | null {
  if (!/application\/ld\+json/i.test(html)) return null;
  for (const o of jsonLdObjects(html)) {
    const h = typeOf(o).endsWith("Reservation") ? fromReservation(o) : fromOther(o);
    if (h) return clamp(h);
  }
  return null;
}

const cut = (s: string | undefined, n: number) => (s ? s.slice(0, n) : undefined);
function clamp(h: Highlight): Highlight {
  const out: Highlight = { type: h.type, title: cut(h.title, 140)! };
  for (const k of ["place", "code", "codeLabel", "detail", "provider"] as const) if (h[k]) out[k] = cut(h[k], 120);
  if (h.url) out.url = cut(h.url, 1000);
  if (h.start) out.start = h.start;
  if (h.end) out.end = h.end;
  return out;
}

/** Only authenticated senders get highlights: a forged confirmation shouldn't look official. */
export function trustedForHighlights(auth: { spf?: string; dkim?: string; dmarc?: string } | undefined): boolean {
  if (!auth) return false;
  if (auth.dmarc === "fail") return false;
  return auth.dkim === "pass" || auth.spf === "pass";
}
