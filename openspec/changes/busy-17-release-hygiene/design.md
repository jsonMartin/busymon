# Design

## Scope

This change covers setup diagnosis and the next catalog controls check. CI coverage uses the repository hygiene workflow and its separate follow-up.

## Firmware boundary

Check the target firmware's app inventory and version endpoints against its `/openapi.yaml`. If the endpoints cannot establish compatibility or reachability, use the USB Apps tab and live readings as manual checks.

## Diagnostic process boundary

Exclude the diagnostic invocation from the running service inventory so it can still guide a manual start.
