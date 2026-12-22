# omp-team

![The omp-team board: cards grouped by status, with one card open](docs/images/cards.png)

## Persistent agents

omp-team gives your project a team of AI agent chats. Each chat has one role: director, implementer, review or QA.
The chats stay open for a long time and keep their history. They share one board of cards and send messages to
each other.

You do not use one chat for all the work. You give each job to the role that owns it.

The team is not fixed. Tell the director what you need, and it changes the team: new roles, new workflow steps,
schedules, environments and rules.

omp-team is a plugin for [oh-my-pi](https://github.com/can1357/oh-my-pi) (omp).

## Why

I started with two omp windows: one to implement and one to test. I saw that persistent roles gave better quality
and faster results than one chat that does everything. That setup is now the `solo` preset: one implementer and
one reviewer.

omp-team grows that idea into a team.

## Main features

**Roles that persist.** Each role has its own omp session. When you start a role again, it opens the same session.
The role keeps what it learned about your project.

**A shared card board.** Agents file, move and comment on cards. The workflow rules say which role can do each
move. The agents cannot skip a step.

```mermaid
flowchart LR
  you([You]) -->|file a card| director
  director -->|open| impl[implementer]
  impl -->|handed-off| review
  review -->|changes| impl
  review -->|fixed| qa
  qa -->|verified| done([done])
```

**Hand-offs that wake the next role.** When a card moves to a role, that role gets a new turn. You do not copy text
between windows.

![The board: one column per stage](docs/images/board.png)

**A team that you change by asking.** You do not need to learn the config. Tell the director what you need, for
example:

- "Add a security reviewer. It checks each change after review and before QA."
- "Let the implementers run only two e2e test runs at a time."
- "Run QA on the stand every night at 2:00."
- "Add a designer role that files UI cards. It cannot move cards to fixed."

The director edits `.agents/team.jsonc` and the role prompts in `.agents/prompts/`. The hub loads the change
immediately. All agents follow the new rules on their next turn. You do not restart them.

**Talk to the team in one chat.** The Team page is a group chat of you and all agents. You see what each agent
says, the messages between agents, and the files each one edited. Type `@` to choose who gets your message. Pause an
agent to stop its work and keep its session open. Press Play to continue, also after an error or a rate limit.

![The Team page: the crew, the group chat and the activity list](docs/images/team.png)

The Workflow page shows your workflow as a live map. Each agent sits on the status of the card it works on. Arrows
show the last card moves.

The Town page shows the same team as an office. Each active board column is a room. A waiting card is a desk.
Agents sit at the desk of their card, rest in the lounge when idle, and sleep when their session is not running.
Messages fly to their recipients as envelopes.

![The Town page: an isometric office with a room per board column](docs/images/town.png)

## How to use

You need [Bun](https://bun.sh) 1.4.4 or later and omp 19.5.1 or later.

1. Install the plugin:

   ```sh
   git clone git@github.com:theuargb/omp-team-plugin.git ~/src/omp-team
   cd ~/src/omp-team && bun install
   omp plugin link ~/src/omp-team
   alias omp-team="bun ~/src/omp-team/src/cli.ts"
   ```

2. Set up your project. The wizard asks for a preset: `solo` (implementer, review) or `small` (director, two
   implementers, review, QA).

   ```sh
   cd your-project
   omp-team init
   ```

3. Start each role in its own terminal:

   ```sh
   omp-team start implementer
   omp-team start review
   ```

4. Open the board:

   ```sh
   omp-team board --open
   ```

5. Make a card on the board. The roles do the rest. You read their comments and answer when they ask you.

6. To change the team, ask the director (in the `solo` preset, ask any session). You can also edit
   `.agents/team.jsonc` and `.agents/prompts/` yourself. Run `omp-team doctor` to check the config.

## Additional features

- **Board pages:** cards, kanban board, Workflow, Team, Town, environments and schedules. Press ⌘K to go to any card
  or page.
- **Prompt and contract:** select an agent on the Team page to edit its prompt file or to read what its session is
  told.
- **Sources:** pick a project to browse its files read-only, including hidden and ignored folders. Open a text
  file to see numbered lines, or share its board URL. Refresh to see disk changes. Symlinks aren't followed.
- **Model per role:** set the model and the reasoning effort of each role on the board. Running sessions change at
  once.
- **Waiting on you:** the bell lists questions from running roles and card pings. Click a question to answer
  in the role's Session tab, or answer in its terminal. Cancelling the question ends that turn.
- **Session control:** play, pause, restart or shut down a role's session from the board (Team page or ⌘K), or play
  and pause all of them.
- **Accounts:** the header's account button lists every omp account on the machine with its usage limits.
- **Messages by role:** an agent sends a message to `review`, not to a process. If the role is not running, the
  message waits in its inbox.
- **Environments:** the hub starts and stops your dev servers and tasks. You set which roles can use each one.
  See [docs/environments.md](docs/environments.md).
- **Worktrees:** each implementer can work in its own git worktree. Environment actions use the checkout of the
  role that asks for them.
- **Schedules:** a role runs at a set time, for example a nightly QA run. The run arrives in the role's own
  session, like a card hand-off.
- **Machine policy and locks:** block commands for some roles. Run heavy commands (builds, e2e tests) only a set
  number at a time.
- **Notifications:** a desktop notice when an agent asks you a question or a session is stuck.

The full reference (all commands, agent tools and config keys) is in [docs/reference.md](docs/reference.md).
