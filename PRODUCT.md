# Notifierr

<!-- impeccable:product-schema 1 -->

## Platform

Web

## Stack

Node.js and SQLite, with optional Docker Compose deployment.

## Purpose

Notifierr tracks movie and series requests from Seerr approval to library availability. The dashboard prioritizes active requests, current download progress and reported time remaining. Request details show the events behind each status and the delivery outcome for each destination.

## Scope

Notifierr reads status information from existing services and sends individual notifications through Telegram and outgoing JSON webhooks. Each destination has an independent event filter. Existing service settings and webhooks remain unchanged.

The dashboard distinguishes an imported file from a title confirmed in the library. Unknown estimates and unobserved transitions remain unspecified. A separate in-memory demo simulates the request lifecycle without contacting external services.
