# Krikbuzz Live - Architecture

## Overview
Krikbuzz Live is a real-time cricket match centre with live scores, ball-by-ball updates, predictions, leaderboard, moderated chat and Ask the Match.

Match data is simulated for demonstration purposes.

## Technology Stack
- Node.js and Express
- WebSockets (ws)
- PostgreSQL-compatible PGlite storage
- HTML, CSS and JavaScript
- Optional Groq and Gemini AI integration
- Node.js built-in test runner
- Optional Redis

## High-Level Architecture

Browser
  |
HTTP and WebSocket
  |
Express Server
  |
Application Modules
  |
Database and WebSocket Hub
  |
Connected Clients

## Main Modules
- server.js: Starts the server.
- app.js: Application routes and middleware.
- db.js: Database connection and tables.
- auth.js: Authentication and roles.
- cricket.js: Cricket scoring rules.
- simulator.js: Generates simulated match events.
- hub.js: WebSocket connections.
- bus.js: Event communication.
- ask.js: Ask the Match functionality.
- ai.js and llm.js: AI integration.
- moderation.js: Chat moderation.
- teams.js: Team-related functionality.
- config.js: Application configuration.

## Database Design
The application uses seven tables:
- users
- balls
- predictions
- chat
- summaries
- settings
- push_subs

## Real-Time Flow
1. Simulator generates a match event.
2. Event is stored in the database.
3. WebSocket hub publishes the event.
4. Connected clients receive the update.
5. Reconnecting clients can retrieve missed events using a sequence cursor.

## Predictions and Leaderboard
Authenticated users submit over predictions. The server validates submissions, prevents duplicates and locks predictions when the over starts. Points are calculated and shown on the leaderboard.

## Ask the Match and Chat
Ask the Match answers questions using available match information. Chat messages are moderated and rate-limited.

## Database Configuration
The application uses PostgreSQL when DATABASE_URL is configured. Otherwise, it uses embedded PGlite storage.

## Reliability and Testing
Automated tests cover authentication, scoring, predictions, chat moderation, WebSocket replay and Ask the Match responses.

## Deployment
The project includes Docker configuration and a Render Blueprint. Environment variables configure the database, administrator credentials and optional AI provider keys.
