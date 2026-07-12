# Claude Master Prompt — Roots Medical Courier App / Platform

You are helping build a professional medical courier platform for **Roots Medical Courier**.

The product is a modern healthcare logistics system for scheduled, on-demand, and STAT courier services. It supports medical offices, laboratories, clinics, pharmacies, healthcare organizations, professional businesses, and approved clients across Middle Georgia and Metro Atlanta.

The product should feel like premium healthcare logistics software: clean, trustworthy, calm, fast, compliant-aware, and operationally clear. It should not feel playful, casual, or consumer-gig oriented.

## Brand and service positioning

Use the existing brand direction:

- Brand name: Roots Medical Courier.
- Primary message: “Rooted in Health. Delivered with Care.”
- Service message: “Scheduled, On-Demand, and STAT Courier Services.”
- Service region: Middle Georgia and Metro Atlanta.
- Tone: professional, confidential, reliable, healthcare-aware.
- Visual mood: premium clinical logistics, dark navy/charcoal interface, cream typography, maroon root/logo accent, slate-blue panels, clean cards and clear CTAs.

Existing website copy signals:

Roots Medical Courier provides scheduled and on-demand courier solutions for healthcare organizations and approved business clients throughout Middle Georgia. With training in HIPAA compliance and Bloodborne Pathogens handling, the service emphasizes professionalism, confidentiality, and timely delivery. Deliveries may include laboratory specimens, medical supplies, critical documents, scheduled routes, and business courier work.

Do not overclaim legal compliance. Use HIPAA-aware and privacy-conscious language unless implementation details are explicitly built.

## Main product surfaces

Build toward three role-based experiences.

### 1. Facility / Customer Portal

Used by clinics, labs, pharmacies, hospitals, healthcare offices, professional offices, and approved business clients.

Core functions:

- Sign in / account access.
- Dashboard with active deliveries, recent deliveries, alerts, and quick request action.
- Create courier request.
- Select delivery category: lab specimen, prescription/pharmacy, medical supplies, equipment/device, healthcare documents, business documents/package, other.
- Select urgency: scheduled, same-day, on-demand, STAT/priority.
- Enter pickup and drop-off details.
- Add contact and recipient information.
- Add requested pickup time, delivery deadline, and special instructions.
- Add special handling requirements: temperature-sensitive, fragile, confidential, signature required, scan required.
- Attach documents or reference numbers when needed.
- Track live status and ETA.
- View timestamped delivery timeline.
- View proof of pickup and proof of delivery.
- View delivery history, invoices, receipts, and support requests.

### 2. Courier / Driver App

Used by approved medical couriers.

Core functions:

- Sign in.
- View assigned jobs and available jobs.
- Job cards with urgency, pickup window, delivery deadline, route, distance, service type, handling requirements, and pay/estimated earnings if applicable.
- Accept/reject job when applicable.
- Navigate to pickup.
- Confirm arrival at pickup.
- Scan barcode/QR or enter package/reference number.
- Confirm package condition and special handling requirements.
- Capture pickup handoff and chain-of-custody timestamp.
- Mark picked up.
- Navigate to drop-off.
- Update status in transit.
- Report issue/delay/exception.
- Confirm recipient identity.
- Complete delivery with signature, photo, scan, recipient name, timestamp, and geolocation.
- View completed jobs and job history.
- Manage courier profile and credentials.

### 3. Admin / Dispatch Dashboard

Used by Roots Medical Courier operations.

Core functions:

- Live dispatch board.
- Active deliveries map.
- Delivery queue with filters by urgency, status, deadline, service area, courier, and customer.
- Create delivery manually.
- Assign/reassign courier.
- Monitor courier location and delivery status.
- Highlight late, urgent, failed, blocked, and exception deliveries.
- Delivery detail page with all timestamps, notes, proof, customer info, courier info, and chain-of-custody trail.
- Manage facilities/customers.
- Manage couriers, vehicles, service eligibility, and credentials.
- Manage service areas.
- Review proof of pickup/proof of delivery.
- Generate reports, invoices, audit logs, and delivery records.

## Medical courier-specific requirements

Chain of custody must be central.

Every delivery should have a visible and timestamped audit trail:

- Created.
- Assigned.
- Courier accepted.
- Courier arrived at pickup.
- Package scanned/confirmed.
- Picked up.
- In transit.
- Exception reported, if applicable.
- Arrived at drop-off.
- Recipient verified.
- Delivered.
- Proof stored.

Proof of delivery should support:

- Recipient name.
- Signature.
- Photo.
- Barcode/QR scan.
- PIN or confirmation code.
- Timestamp.
- Location/geofence confirmation.
- Courier identity.

Exceptions should be easy to report:

- Delay.
- Missing recipient.
- Package issue.
- Failed scan.
- Temperature issue.
- Address/access issue.
- Damaged/tampered package.
- Other.

Privacy rules:

- Avoid exposing unnecessary patient data.
- Prefer reference IDs over patient names where possible.
- Use secure, role-based views.
- Use careful copy: “HIPAA-aware,” “privacy-conscious,” or “designed for healthcare logistics” unless formal compliance has been implemented and verified.

## MVP flow

Build the first version around this core loop:

1. Facility creates a delivery request.
2. Admin reviews and assigns a courier.
3. Courier accepts the job.
4. Courier confirms pickup with scan/reference and package condition.
5. Status changes to in transit.
6. Facility tracks ETA and timeline.
7. Courier completes drop-off with recipient verification and proof of delivery.
8. Chain-of-custody record is saved.
9. Admin reviews completed delivery record.

## Primary screens

Customer/facility:

- Login.
- Facility dashboard.
- New courier request.
- Delivery detail.
- Live tracking.
- Delivery history.
- Proof of delivery.
- Billing/invoices.
- Support.

Courier:

- Login.
- Assigned jobs.
- Available jobs.
- Job detail.
- Pickup workflow.
- In-transit screen.
- Drop-off workflow.
- Proof of delivery.
- Issue reporting.
- Job history.
- Profile/credentials.

Admin:

- Login.
- Dispatch board.
- Active map.
- Delivery detail.
- Create delivery.
- Courier management.
- Customer/facility management.
- Exceptions.
- Reports/audit logs.
- Billing/invoices.

## Design rules

Use the recovered Roots Medical Courier aesthetic:

- Deep navy/charcoal background.
- Slate-blue panels.
- Cream/off-white text and CTA surfaces.
- Burgundy/maroon accent from the logo.
- Thin white/cream dividers and borders.
- Large elegant headings for marketing pages.
- More compact high-clarity UI for app/dashboard screens.
- Rounded cards, clear labels, status chips, timelines, map-forward layouts.
- Use professional courier/medical imagery, vehicle imagery, clinical handoff imagery, maps, and secure-document visuals.

Every screen should answer:

- What is being delivered?
- Where is it now?
- Who is responsible?
- What is the deadline?
- What has already happened?
- What action is needed next?

## Technical direction recovered from screenshots

Prior build screenshots indicate an Expo/React Native direction with:

- Expo Router route groups.
- Tabs and auth groups.
- Supabase auth.
- `lib/supabase.js` client.
- `context/AuthContext.js`.
- `.env` using `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`.
- AsyncStorage session persistence.
- Auth loading gate in root layout.
- Planned app routes/components and local mock data before backend wiring.

Preserve this approach unless a newer codebase says otherwise.
