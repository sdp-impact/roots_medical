# Technical Build Notes Recovered from Screenshots

The uploaded screenshots include prior build notes that appear to reference an Expo/React Native app scaffold.

## Recovered technical signals

- Expo Router was being introduced.
- Planned route groups included `(auth)` and `(tabs)`.
- Four main placeholder tab screens were mentioned in earlier scaffold notes: Feed, Events, Create/Upload, Profile. These should now be replaced or repurposed for medical courier workflows.
- `app/_layout.js` and tab layouts were planned.
- Supabase auth had been wired with:
  - `lib/supabase.js`.
  - `context/AuthContext.js`.
  - `.env` variables: `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY`.
  - AsyncStorage session persistence.
  - Auth loading splash gate in root layout.
  - Sign in / sign up / sign out methods.
- Screenshots mention that Expo Doctor checks passed and the web bundle compiled cleanly.

## Recommended app route structure

```txt
app/
  _layout.js
  (auth)/
    sign-in.js
    sign-up.js
  (facility)/
    dashboard.js
    deliveries.js
    request-delivery.js
    delivery/[id].js
    tracking/[id].js
    history.js
    support.js
  (courier)/
    jobs.js
    job/[id].js
    pickup/[id].js
    transit/[id].js
    dropoff/[id].js
    proof/[id].js
    history.js
    profile.js
  (admin)/
    dispatch.js
    map.js
    deliveries/[id].js
    couriers.js
    customers.js
    exceptions.js
    reports.js
components/
  StatusChip.js
  DeliveryCard.js
  Timeline.js
  ProofBlock.js
  ChainOfCustodyLog.js
  MapPanel.js
  RequestForm.js
  ExceptionBanner.js
lib/
  supabase.js
context/
  AuthContext.js
constants/
  Colors.js
  mockData.js
```

## Suggested first build sequence

1. Confirm Expo app boots.
2. Preserve Supabase auth wiring.
3. Create role-aware mock users.
4. Build shared design system: colors, cards, typography, buttons, status chips.
5. Build facility request flow with mock data.
6. Build delivery timeline/detail screen.
7. Build courier job detail and pickup/drop-off flows.
8. Build admin dispatch board using mock deliveries.
9. Wire Supabase tables after mock UX is validated.

## Suggested Supabase tables later

- profiles
- facilities
- couriers
- vehicles
- deliveries
- delivery_events
- proof_files
- exceptions
- invoices
- service_areas
