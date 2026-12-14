# omp-team

![The omp-team board: cards grouped by status, with one card open](docs/images/cards.png)

## Persistent agents

omp-team gives your project a team of AI agent chats. Each chat has one role: director, implementer, review or QA.
The chats stay open for a long time and keep their history. They share one board of cards and send messages to
each other.

You do not use one chat for all the work. You give each job to the role that owns it.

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

## How to use

You need [bun](https://bun.sh) and omp 19.5 or later.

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

To change the rules, edit `.agents/team.jsonc`. To change what a role does, edit its prompt in `.agents/prompts/`.
The agents get the change on their next turn. You do not need to restart them.

## Additional features

![The workflow graph: statuses and the roles that move cards between them](docs/images/workflow.png)

- **Board pages:** cards, kanban board, Team (the workflow graph with each agent on the status of its card, and a
  live list of messages and wake-ups), Town (an isometric office with a room per board column, where agents sit
  at their card's desk, rest in the lounge or sleep off duty), prompts and contracts. Press ⌘K to go to any card
  or page.
- **Messages by role:** an agent sends a message to `review`, not to a process. If the role is not running, the
  message waits in its inbox.
- **Environments:** the hub starts and stops your dev servers and tasks. You set which roles can use each one.
  See [docs/environments.md](docs/environments.md).
- **Worktrees:** each implementer can work in its own git worktree.
- **Schedules:** a role runs at a set time, for example a nightly QA run.
- **Machine policy and locks:** block commands for some roles. Run heavy commands (builds, e2e tests) only a set
  number at a time.
- **Notifications:** a desktop notice when an agent asks you a question or a session is stuck.

The full reference (all commands, agent tools and config keys) is in [docs/reference.md](docs/reference.md).
