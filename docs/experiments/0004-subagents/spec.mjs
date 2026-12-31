// The fictional domain: 40 modules, their public names, style picks and event wiring.
// Everything is seeded, so the generator, the judge and the self-test agree without a manifest.

export function rng(text) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const shuffle = (list, next) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

// module | entity | label | kind field:values | quantity | unit price | date | statuses
const TABLE = `
invoices|Invoice|customer|series:standard,proforma,credit|hours|hourlyRate|issuedOn|draft,sent,paid
orders|Order|buyer|channel:web,phone,counter|units|unitPrice|placedOn|open,packed,shipped
shipments|Shipment|consignee|mode:road,rail,air|parcels|parcelFee|pickupOn|planned,moving,delivered
refunds|Refund|claimant|cause:damaged,late,unwanted|pieces|pieceValue|claimedOn|asked,approved,settled
subscriptions|Subscription|subscriber|tier:basic,plus,studio|seats|seatPrice|startsOn|trial,active,ended
vendors|Vendor|company|field:paper,metal,textile|contracts|contractFee|signedOn|new,vetted,preferred
contracts|Contract|counterparty|scope:supply,service,lease|months|monthlyFee|effectiveOn|draft,signed,closed
payments|Payment|payer|method:card,transfer,cash|parts|partAmount|receivedOn|pending,cleared,booked
payouts|Payout|payee|route:bank,wallet,voucher|shares|shareValue|scheduledOn|queued,released,confirmed
coupons|Coupon|campaign|audience:everyone,returning,staff|copies|faceValue|validFrom|draft,live,retired
warehouses|Warehouse|site|climate:ambient,chilled,frozen|bays|bayRent|openedOn|planned,fitted,running
stock-items|StockItem|sku|grade:new,opened,repaired|count|unitCost|countedOn|counted,shelved,sold
suppliers|Supplier|tradeName|rank:gold,silver,bronze|lots|lotPrice|joinedOn|invited,checked,trusted
bookings|Booking|guest|room:single,double,suite|nights|nightlyRate|arrivesOn|held,confirmed,completed
events-hall|HallEvent|organiser|layout:theatre,banquet,classroom|tables|tableFee|heldOn|sketch,agreed,done
tickets|Ticket|reporter|severity:minor,major,critical|effortHours|supportRate|raisedOn|open,assigned,solved
projects|Project|sponsor|method:fixed,hourly,retainer|sprints|sprintCost|kickoffOn|idea,running,finished
timesheets|Timesheet|worker|shift:day,evening,night|workedHours|payRate|workedOn|filled,checked,locked
expenses|Expense|spender|category:travel,meals,equipment|receipts|averageCost|spentOn|noted,approved,repaid
assets|Asset|assetTag|family:laptop,phone,furniture|yearsLeft|yearlyCost|boughtOn|ordered,used,scrapped
licences|Licence|product|holder:person,team,company|activations|activationFee|grantedOn|requested,granted,expired
courses|Course|title|format:online,onsite,mixed|lessons|lessonFee|beginsOn|draft,published,archived
enrolments|Enrolment|learner|funding:self,employer,grant|modules|moduleFee|enrolledOn|applied,accepted,graduated
exams|Exam|candidate|paper:written,oral,practical|attempts|attemptFee|sittingOn|registered,sat,marked
menus|Menu|chef|service:lunch,dinner,brunch|covers|coverPrice|servedOn|draft,printed,served
recipes|Recipe|dish|diet:vegan,vegetarian,any|portions|portionCost|testedOn|idea,tested,approved
deliveries|Delivery|recipient|window:morning,noon,evening|stops|stopFee|dueOn|planned,loaded,dropped
vehicles|Vehicle|plate|body:van,truck,cargobike|trips|tripCost|inspectedOn|registered,cleared,parked
repairs|Repair|ownerName|urgency:routine,soon,urgent|labourHours|labourRate|reportedOn|logged,working,fixed
inspections|Inspection|inspector|area:roof,wiring,plumbing|visits|visitFee|visitOn|booked,visited,signed
permits|Permit|applicant|zone:north,harbour,centre|weeks|weeklyFee|filedOn|filed,reviewed,issued
donations|Donation|donor|purpose:general,library,garden|pledges|pledgeValue|pledgedOn|promised,received,thanked
grants|Grant|grantee|stream:research,arts,sport|instalments|instalmentValue|awardedOn|proposed,awarded,spent
memberships|Membership|member|plan:single,family,senior|periods|periodFee|renewedOn|new,active,lapsed
classes|FitnessClass|coach|level:easy,steady,hard|sessions|sessionFee|firstOn|planned,running,ended
rentals|Rental|renter|gear:tent,kayak,skis|days|dailyRate|collectedOn|reserved,out,returned
auctions|Auction|consignor|lotType:print,ceramic,furniture|lotsOffered|entryFee|opensOn|listed,bidding,hammered
royalties|Royalty|author|medium:print,audio,screen|copiesSold|copyShare|reportedOn|estimated,verified,credited
forecasts|Forecast|analyst|horizon:month,quarter,year|scenarios|scenarioCost|producedOn|rough,reviewed,frozen
surveys|Survey|topic|panel:customers,staff,public|responses|responseCost|launchedOn|draft,fielding,closed`;

const AREAS = ['billing', 'logistics', 'people', 'support', 'catalog'];
const upper = (s) => s[0].toUpperCase() + s.slice(1);
const camel = (s) => s.replace(/-(\w)/g, (_, c) => c.toUpperCase());

export const MODULES = TABLE.trim().split('\n').map((line, index) => {
  const [name, entity, label, kindSpec, qty, price, date, flow] = line.split('|');
  const [kind, kinds] = kindSpec.split(':');
  const next = rng(`style:${name}`);
  const n = (max) => Math.floor(next() * max);
  const pick = (...list) => list[n(list.length)];
  const one = entity[0].toLowerCase() + entity.slice(1);
  const many = upper(camel(name));
  const snake = entity.replace(/(?<=.)([A-Z])/g, '_$1').toUpperCase();
  return {
    name, entity, one, many, snake, index, label, kind, qty, price, date,
    kinds: kinds.split(','), flow: flow.split(','), area: AREAS[index % AREAS.length],
    prefix: camel(name).slice(0, 3).toLowerCase(),
    term: 7 + n(39), shape: n(4), tax: pick(0.2, 0.08, 0.055), rebate: pick(0.1, 0.05, 0.15), handling: pick(1.5, 4, 2.25),
    tierAt: pick(5, 10, 20), factors: [1, 1.1, 1.25],
    limits: { perOwner: 20 + n(30), pageSize: 25 + n(30), noteLength: 80 + n(160) },
    fn: {
      create: pick('create', 'open', 'register', 'add') + entity,
      update: pick('update', 'revise', 'amend', 'edit') + entity,
      remove: pick('remove', 'archive', 'discard', 'withdraw') + entity,
      advance: pick('advance', 'progress', 'moveOn') + entity,
      get: pick('get', 'load', 'fetch') + entity,
      list: pick('list', 'browse', 'page') + many,
      byKind: pick('list', 'find') + many + 'By' + upper(kind),
      total: pick('quote', 'price', 'total') + entity,
      ownerTotal: pick('ownerTotalOf', 'balanceOf', 'spendOn') + many,
      due: one + pick('DueOn', 'Deadline', 'FollowUpDay'),
      day: one + pick('Day', 'DateLabel', 'Stamp'),
      month: one + pick('Month', 'PeriodKey', 'MonthKey'),
      row: 'to' + entity + pick('Row', 'Record', 'Export'),
      check: pick('validate', 'parse', 'check') + entity,
      checkPatch: pick('validate', 'parse', 'check') + entity + 'Patch',
      watch: 'watch' + pick('For', 'Upstream', 'Sources') + many,
    },
    v: {
      R: pick('record', 'row', 'item', 'entry', one), I: pick('input', 'payload', 'data', 'fields'), C: pick('ctx', 'session', 'caller'),
      raw: pick('gross', 'baseAmount', 'computeAmount', 'rawValue'), must: pick('mustFind', 'requireExisting', 'loadLive'),
      repo: n(3), routes: n(3), val: n(3), round: n(3), live: n(4), page: n(4), limit: n(3), err: n(3), aud: n(3), perm: n(3),
      day: n(3), month: n(3), due: n(3), bad: n(3), order: next(),
    },
  };
});

// ---- event wiring (same in every generated project) ----
const PAST = { create: 'created', update: 'updated', remove: 'removed' };
(() => {
  const next = rng('events');
  const order = shuffle(MODULES, next);
  order.slice(0, 27).forEach((m, i) => {
    const style = i % 4;
    const verbs = style === 3 ? ['advance'] : shuffle(Object.keys(PAST), next).slice(0, 1 + Math.floor(next() * 3));
    const topicOf = (verb) => [`${m.area}.${m.one}-${PAST[verb]}`, `${m.name}.${PAST[verb]}`, `${m.name}:${PAST[verb]}`][style];
    m.emit = { style, verbs, topics: style === 3 ? m.flow.slice(1).map((s) => `${m.name}/${s}`) : verbs.map(topicOf) };
    m.topicRefs = m.emit.topics.map((topic, t) => ({ topic, style, module: m, past: PAST[verbs[t]] }));
  });
  const refs = order.flatMap((m) => m.topicRefs ?? []);
  // Listeners: 16 modules, the last 4 are written but never started by the app.
  shuffle(MODULES, next).slice(0, 16).forEach((m, i) => {
    m.watch = { style: i % 2, live: i < 12, refs: shuffle(refs.filter((r) => r.module !== m), next).slice(0, 1 + Math.floor(next() * 3)) };
  });
  // Dead code that looks like a publisher.
  const constants = refs.filter((r) => r.style === 0);
  order.slice(27, 32).forEach((m, i) => { m.deadEmit = constants[(i * 3) % constants.length]; });
})();

export const eventMap = () => Object.fromEntries(MODULES.map((m) => [m.name, {
  emits: [...(m.emit?.topics ?? [])].sort(),
  consumes: m.watch?.live ? m.watch.refs.map((r) => r.topic).sort() : [],
}]));
