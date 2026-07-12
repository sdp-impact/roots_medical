# Product Spec — Medical Courier Platform

## Roles

### Facility user

Healthcare organization or approved business client requesting courier service.

### Courier user

Approved Roots Medical Courier driver handling assignments.

### Admin/dispatcher

Operations user managing requests, courier assignment, active monitoring, exceptions, records, and billing.

## Delivery object

Each delivery should support these fields:

- Delivery ID.
- Customer/facility.
- Requester name and contact.
- Pickup address/contact/instructions.
- Drop-off address/contact/instructions.
- Service type.
- Urgency.
- Requested pickup time.
- Delivery deadline.
- Package/reference number.
- Special handling flags.
- Temperature requirement, if applicable.
- Courier assignment.
- Current status.
- Timeline events.
- Proof of pickup.
- Proof of delivery.
- Exception reports.
- Billing/invoice status.

## Core statuses

- Draft.
- Requested.
- Assigned.
- Accepted.
- En route to pickup.
- Arrived at pickup.
- Picked up.
- In transit.
- Arrived at drop-off.
- Delivered.
- Completed.
- Canceled.
- Exception.

## Urgency levels

- Scheduled.
- On-demand.
- Same-day.
- STAT / priority.

## Service categories

- Laboratory specimens.
- Medical supplies.
- Pharmacy/prescription.
- Healthcare documents.
- Medical equipment/device.
- Business documents/package.
- Scheduled route.
- Other.

## MVP acceptance criteria

A usable MVP is complete when:

- Facility can create a request.
- Admin can view requests and assign courier.
- Courier can accept and progress a delivery through pickup, in-transit, and delivered.
- Facility can see current status and timeline.
- Proof of delivery is captured.
- Chain-of-custody log is visible in admin delivery detail.
- Exceptions can be reported and reviewed.
