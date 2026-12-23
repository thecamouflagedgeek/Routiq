<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="frontend/public/routiq-wordmark-dark.png" />
  <img src="frontend/public/routiq-wordmark-light.png" alt="Routiq" width="280" />
</picture>

### Navigation that cares whether you arrive safely, not just how fast

[![Live demo](https://img.shields.io/badge/Live%20demo-open-73B5CB?style=flat-square&logo=vercel&logoColor=white)](https://routiq-gilt.vercel.app/) ![Built for Devfolio Hackathon](https://img.shields.io/badge/Built%20for-Devfolio%20Hackathon-3770FF?style=flat-square) ![Status prototype](https://img.shields.io/badge/Status-prototype-F59E0B?style=flat-square)

![React 19](https://img.shields.io/badge/React-19-20232A?style=flat-square&logo=react&logoColor=61DAFB) ![TypeScript 6](https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript&logoColor=white) ![Vite 8](https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white) ![Tailwind CSS 4](https://img.shields.io/badge/Tailwind%20CSS-4-0F172A?style=flat-square&logo=tailwindcss&logoColor=38BDF8) ![MapLibre GL](https://img.shields.io/badge/MapLibre-GL-396CB2?style=flat-square&logo=maplibre&logoColor=white) ![Python 3.13](https://img.shields.io/badge/Python-3.13-3776AB?style=flat-square&logo=python&logoColor=white) ![FastAPI backend](https://img.shields.io/badge/FastAPI-backend-009688?style=flat-square&logo=fastapi&logoColor=white)

[Live demo](https://routiq-gilt.vercel.app/) · [Features](#features) · [How it works](#how-it-works) · [Run it](#run-it-yourself) · [Team](#team)

</div>

![Planning a route from Bandra West to Malad West, coloured by road safety](docs/images/plan.jpg)

Routiq is a road-safety navigator. It shows how risky each stretch of a route is and why, talks to the driver to notice tiredness, and helps find a hospital in an emergency.

`road-safety` `navigation` `drowsiness-detection` `voice-assistant` `hackathon` `mumbai` `multilingual` `react` `fastapi` `maplibre`

## Why we made it

Most maps answer one question: what is the fastest way there? They don't tell you that the next junction is a known accident blackspot, or notice that you have stopped answering at 2 am.

Routiq is built around three ideas:

| | |
|---|---|
| **Predict** | Show the risky stretches before you reach them |
| **Prevent** | Warn you out loud, and keep talking so tiredness is noticed early |
| **Respond** | When something goes wrong, find the best hospital and the way there |

## Features

### Safer routes
- Every stretch of road gets a safety score from 0 to 100, with the reasons behind it.
- Compare routes by safety, or switch to the Traffic view to compare them by traffic.
- Uses 200 recorded risk locations in Mumbai: high-risk corridors, blackspot junctions and pedestrian hit-and-run spots.

### Navigation with a voice
- Turn-by-turn directions, with spoken warnings before accident-prone areas.
- A demo drive that plays a whole trip, so you can try it without leaving your chair.

![A demo drive with turn directions and Sleep Drive switched on](docs/images/drive.jpg)

### Sleep Drive
Routiq starts talking when you set off. It learns how quickly you normally answer, then watches for slow, unclear or missing answers.

| State | Checks in | What it does |
|---|---|---|
| Normal | Every 10–15 min | Asks a short question |
| Higher risk: late night, mid-afternoon, long or monotonous drives | Every 5 min | Asks more often |
| Warning | Every 1–2 min | Tells you to stop and names the next known stop with its distance |
| No response | Asks again within seconds | Sounds a loud alarm until you answer |

- Say you're sleepy, dizzy or unwell and it tells you to stop, whatever your score is.
- One slow answer only leads to another question. Noise and microphone trouble don't lower your score.
- The check-in rules run on the phone, so they keep working with AI conversation off.

### Speak your own language
Routiq asks which language you want and always answers in it. You can talk back in any supported language, or mix them.

English · हिंदी · தமிழ் · తెలుగు · ಕನ್ನಡ · മലയാളം · मराठी · বাংলা · ગુજરાતી · ਪੰਜਾਬੀ · ଓଡ଼ିଆ

### Civic Pulse
Report potholes, flooding, accidents and more, with a photo. Drivers nearby can confirm or dispute a report, and old reports expire by themselves.

### Ask Routiq
Ask by voice for a petrol pump, food, the time left or the dangers ahead. In browsers that support it, you can also say "Hey Routiq".

### Emergency help
Finds nearby hospitals, ranks them by driving time and shows the way. **The 112 call in the app is a simulation. It never calls anyone.**

### Places and memories
Save your favourite places and keep journeys with photos and notes.

## How it works

```mermaid
flowchart LR
  D([Driver]) <-->|voice and map| A[Routiq app<br/>React + MapLibre]
  A --- S[Sleep Drive<br/>attention score and check-ins]
  A <--> B[Backend<br/>FastAPI]
  B --> R[Route safety score]
  B --> E[Emergency and hospitals]
  B --> C[Civic Pulse reports]
  R --- M[(Mumbai risk data)]
  B <--> X[Maps, traffic, weather,<br/>speech and AI services]
```

**The safety score** combines five things:

| Hazards | Accident history | Lighting | Road quality | Traffic |
|:---:|:---:|:---:|:---:|:---:|
| 30% | 25% | 20% | 15% | 10% |

We have no lighting or road-surface dataset, so those two stay neutral until someone reports a problem.

**Outside services.** Every key stays on the backend except the map tile key.

| Job | Service |
|---|---|
| Understanding speech and translation | Sarvam |
| Voice | ElevenLabs, Sarvam |
| Conversation | Groq |
| Places, hospitals and routing | Geoapify, OpenStreetMap, OSRM |
| Live traffic | TomTom |
| Weather | OpenWeatherMap |
| Business search | SerpApi |

## Run it yourself

You need Python 3.13 and Node.js 22.18 or newer.

**1. Backend**

```bash
cd backend
python3 -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env            # then add your keys
uvicorn app.main:app --reload --port 8000
```

**2. Frontend**, in a second terminal

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

Open http://localhost:5173 in Chrome and allow the microphone and location.

The app starts without any keys, with fewer live features. For the full voice experience add `SARVAM_API_KEY`, `ELEVENLABS_API_KEY` and `GROQ_API_KEY`. Never commit `.env`.

<details>
<summary><b>Settings and deployment</b></summary>

- `VITE_API_URL` tells the frontend where the backend is. For the deployed one, use `https://routiq-o2j2.onrender.com`.
- `FRONTEND_URL` on the backend lists the sites allowed to call it.
- `VITE_CIVIC_ALERT_METERS` sets how early danger warnings are spoken: 100 to 2000 m, 500 by default.
- `CIVIC_*` settings for community reports are in `backend/app/config.py`.
- Every Sleep Drive timing and threshold is in `frontend/src/config/sleepDrive.ts`.

</details>

<details>
<summary><b>Run the tests</b></summary>

```bash
cd frontend && node --test tests/*.test.mjs
```

```bash
cd backend && pip install pytest && python -m pytest tests
```

</details>

## Project structure

```text
Routiq/
├── frontend/
│   ├── src/pages/        Map, Sleep Drive and Emergency screens
│   ├── src/services/     Voice, conversation and attention score
│   ├── src/config/       Sleep Drive settings
│   └── tests/
└── backend/
    ├── app/services/     Safety score, emergency, speech and AI
    ├── app/providers/    Maps, traffic, weather and hospitals
    ├── app/data/         Mumbai risk data
    └── tests/
```

## Team

Built by **Team Deoncodes**

<table>
  <tr>
    <td align="center" width="25%">
      <a href="https://github.com/Deon-codes">
        <img src="https://github.com/Deon-codes.png?size=200" width="110" alt="Deon-codes" /><br />
        <b>Deon-codes</b>
      </a>
    </td>
    <td align="center" width="25%">
      <a href="https://github.com/thecamouflagedgeek">
        <img src="https://github.com/thecamouflagedgeek.png?size=200" width="110" alt="thecamouflagedgeek" /><br />
        <b>thecamouflagedgeek</b>
      </a>
    </td>
    <td align="center" width="25%">
      <a href="https://github.com/YashDoesStuff">
        <img src="https://github.com/YashDoesStuff.png?size=200" width="110" alt="YashDoesStuff" /><br />
        <b>YashDoesStuff</b>
      </a>
    </td>
    <td align="center" width="25%">
      <a href="https://github.com/jarviss27">
        <img src="https://github.com/jarviss27.png?size=200" width="110" alt="jarviss27" /><br />
        <b>jarviss27</b>
      </a>
    </td>
  </tr>
</table>

Part of the Devfolio Hackathon · OffCampus Code: `PHFRPC`

## Please drive safely

Routiq is a prototype made for learning. Its safety scores, tiredness checks and arrival times are estimates, and Sleep Drive's timings have not been tested on real drivers. A good score never means it is safe to drive. If you feel sleepy, stop somewhere safe and rest. In a real emergency, call 112 yourself.
