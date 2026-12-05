# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Delegated: React 19 + Vite SPA (hash routing) served by a Hono server that runs on Node (Docker) or Cloudflare Workers; plain CSS, no UI framework. Chosen for a single-container self-host or the Cloudflare free plan.

## Users

A household (parents, adult children, others who handle paperwork), a small business (owners, partners, an accountant or office staff), or one person managing their own papers. Members upload, organise and print from a phone, Windows PC or Mac. Not all members are technical; the person hosting the server usually is.

## Product Purpose

Kagaz keeps everyday paper documents (Aadhaar, PAN, passport, voter ID, driving licence, GST and Udyam registrations, licences, electricity/water/gas bills, statements, insurance) as digital copies, organised by person and category, with versions: renewed IDs replace old ones while history is kept, bills accumulate per month. Success: someone at a printer can get "Dad's Aadhaar, front and back on one page, two copies" in under a minute. It also keeps 2FA backup codes, separate from the password manager and cloud drive, and prints them for the paper file.

## Positioning

Self-hosted, free-tier vault for households and small businesses, centred on printing: real-size ID-card print layouts, print trays combining several documents into one PDF, in-browser unlocking of password-protected PDFs (e-Aadhaar). Secure by default (encryption at rest) while keeping forgotten passwords recoverable.

## Operating Context

Used in a hurry: at a home printer, before an office visit, at a print shop. Printing goes through the OS print dialog to USB/network printers. Indian document conventions: e-Aadhaar PDF passwords, self-attested photocopies, ID-1 card size.

## Capabilities and Constraints

Setup wizard (household, small business, just me), people, categories, documents, versions, files (JPEG/PNG/PDF), print tray to PDF, 2FA backup codes (private or shared with admins, password re-check to view, printable sheet), roles (admin/editor/viewer), invites, optional two-step sign-in (authenticator app), recovery codes, admin reset links, encrypted backups, activity log, AI assistant access over MCP (per-person keys, can be turned off per server). English only, standard density.

## Product Principles

1. Find and print fast beats everything else.
2. Recoverable over absolute: no lockouts from a forgotten password.
3. Never lose a document: versions are kept, backups are portable.
4. Nothing technical in the way of non-technical members.

## Brand Commitments

Visual direction (chosen by the user, 2026-12-05): a familiar, clean, conventional app look. No themed world or decoration. Benchmark: the craft level of Apple Files and Google Drive. Executed straight, without quirks.
