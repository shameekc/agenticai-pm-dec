# Agent-driven Automation in Products
**Institute of Product Leadership · Cohort ICAIPM-2026H · 6:00–9:00 PM IST**
Prof. Shameek Chakravarty

| Session | Date | Theme | Materials |
|---|---|---|---|
| 1 | Sat 5 Dec | Foundations, the AI-native PRD, first agent builds | [`session1/`](session1/) |
| 2 | Sun 6 Dec | MCP, planning, multi-agent systems, the eval problem | [`session2/`](session2/) |
| 3 | Sun 13 Dec | Eval harness, guardrails, token economics, HITL, capstone scoping | [`session3/`](session3/) |
| 4 | Sun 20 Dec | Capstone presentations | |

New materials are added to this repo before each session. Pull (or re-download) before every class.

## Start Here

1. **Read the case:** [`case-study/wren-cx-case-study.md`](case-study/wren-cx-case-study.md). Wren CX is the running case for the course.
2. **Optional:** [`case-study/industry-variant-cards.md`](case-study/industry-variant-cards.md) shows the same case in five other industries, if you want to play around.
3. **Open today's handbook:** [`session3/Session3_Student_Handbook.md`](session3/Session3_Student_Handbook.md) (earlier: [Session 1](session1/Session1_Student_Handbook.md), [Session 2](session2/Session2_Student_Handbook.md)). We work through it together in class, and every prompt is in it, ready to paste.

## What's Here

| Folder | Contents |
|---|---|
| `session1/` | The Session 1 handbook |
| `session2/` | The Session 2 handbook and three short decks (`How_MCP_Works.html`, `Build_With_A_Coding_Agent_Deck.html`, `Evals_Deck.html`): download and open in a browser |
| `session3/` | The Session 3 handbook, two teaching decks (`Measure_And_Ship_Deck.html`, `Capstone_Brief_Deck.html`) and the course review quiz (`Course_Review_Quiz.html`): download and open in a browser |
| `agent-harness/` | **Build an agent harness**: a build-along handbook ([`Agent_Harness_Handbook.md`](agent-harness/Agent_Harness_Handbook.md)) that reviews the whole course by building a file-organizing agent on the OpenWorker Harness SDK, in stages (tools → agent → guardrails → memory → evals → traces), plus a tested reference build in `reference/` |
| `case-study/` | The Wren CX case + optional industry variant cards |
| `sample_data/` | Support tickets (`wren_tickets.json`), the simulated CRM (`crm_orders.json`), the golden dataset (`golden_dataset.csv`) and inputs for the PM workflows (`pm_workflow_inputs/`) |
| `mcp-server/` | The Wren mock MCP server (ticket inbox + CRM) for Session 2. Python 3 standard library, nothing to install |
| `templates/` | The Agent Opportunity Canvas (blank) and a filled example for Wren CX |

## Tools

- **Google Antigravity** is the main build tool for the course. If it isn't working on the day, run the handbook prompts in any LLM chat (Claude, ChatGPT, Gemini).
- **Agentic AI Lab:** https://agentic-ai-lab-rho.vercel.app. Browser simulations of each concept on the same Wren case. The handbook links to the right lab at the right point. No login needed.

## Before Session 2 (Sun 6 Dec, 6:00 PM) — connect MCP

Pull this repo, then take 5 minutes before class:

1. Install Python 3 if you don't have it. Step-by-step for Mac and Windows: https://agentic-ai-lab-rho.vercel.app/setup
2. Register the Wren MCP server: follow [`mcp-server/README.md`](mcp-server/README.md).
3. Ask the agent: *"List the tools on the wren MCP server."* You should see 4 tools.

If it won't connect, don't worry: the handbook has simulated tool outputs so you can follow along.

## Homework

Homework 1 (team, problem and canvas) and Homework 2 (individual Agent Teardown) are in section 10 of the Session 1 handbook. Both are due **Fri 11 Dec, end of day**. Section 8 of the Session 2 handbook lists what to add to the Homework 1 canvas.

## Capstone — due Sun 20 Dec (team)

The only take-home work left: build your agent, eval harness and guardrails, run your evals, and present live on 20 Dec. Details: §7–§8 of [the Session 3 handbook](session3/Session3_Student_Handbook.md#7-capstone-briefing--your-teams-canvas-835--900).
