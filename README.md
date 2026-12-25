# JB³ Lead Automation Engine

**An experimental platform for lead intake, research and follow-up workflows.**

## Overview

Project metadata describes a multi-channel lead-intake system with AI-assisted due-diligence research, reply monitoring and Google Sheets synchronisation. This describes the intended product scope; individual capabilities and external integrations have not been live-verified.

The repository includes a React/TypeScript frontend and an Express server entry point (`server.ts`).

## Technology

- React, TypeScript and Vite
- Express server, built with esbuild
- Firebase, Google GenAI, Tailwind CSS, Motion and Recharts dependencies

## Local development

Requires Node.js and npm.

```bash
npm install
npm run dev
```

The development command runs `tsx server.ts`. Configure required environment variables based on `.env.example`, using local secret storage rather than committing credentials.

For a production-style build and start:

```bash
npm run build
npm start
```

For a TypeScript check:

```bash
npm run lint
```

Commands are taken from `package.json`; they have **not** been executed in this documentation review.

## Security and data handling

Lead and customer records may be sensitive. Validate access controls, consent, external-data permissions and integration configuration before using real customer data.

## Project status

**Development / integration verification pending.** Do not interpret the repository as a validated production CRM.

## JB³ portfolio

Part of the broader JB³ portfolio. Integration into OS³ is a future architectural decision, not a current claim.

[JB³ project portfolio](https://github.com/JB3Ai/JB3Ai)
