// plans/22: English for the "help" area (same keys as help.ar.ts).

import type { helpAr } from "./help.ar";

export const helpEn = {
  // The help center page
  "help.title": "Help center",
  "help.heading": "How can we help?",
  "help.searchPlaceholder": "Search help: attaching, levels, Run…",
  "help.noResults": "No results. Try another word, or ask the assistant directly.",
  "help.related": "On the same topic",
  "help.footer": "Didn't find what you need? Ask the assistant itself in a {newChat}, or press {keys} to search everything.",
  "help.footerNewChat": "new chat",

  // Topics
  "help.topic.start": "Getting started",
  "help.topic.chat": "Chat",
  "help.topic.spaces": "Spaces and files",
  "help.topic.outputs": "Outputs and analysis",
  "help.topic.tasks": "Tasks and schedules",
  "help.topic.safety": "Permissions and privacy",
  "help.topic.admin": "For administrators",

  // Article: what
  "help.what.title": "What is OneSpace?",
  "help.what.summary": "A smart assistant for office work: it reads and analyzes your files, writes, and follows up on tasks.",
  "help.what.1": "OneSpace is an assistant that works inside your organization: ask it in your own words, and it searches the files you can read and cites them, analyzes spreadsheets, writes documents, and creates tasks.",
  "help.what.2": "The assistant only sees what you see: it works with your permissions and can't reach a space you're not a member of.",
  "help.what.3": "Start from “New chat” at the top of the sidebar, or press Ctrl+K to search for anything.",

  // Article: first-question
  "help.firstQuestion.title": "Your first question: how do I write a good request?",
  "help.firstQuestion.summary": "Say what you want, from which file, and in what form you want the result.",
  "help.firstQuestion.1": "Write what you want as you'd ask a colleague: “Summarize the leave policy in bullet points, citing the article for each point.”",
  "help.firstQuestion.2": "Attach the file you mean with the + button, or type @ and its name, so it searches that file only.",
  "help.firstQuestion.3": "Say what form you want the result in, if you like: a table, a Word document, a chart, or a searchable page.",
  "help.firstQuestion.4": "Keep going in the same chat: “Add a department column”, “Make it shorter”, “Translate it into Arabic”.",

  // Article: memory
  "help.memory.title": "Memory: my memory and space memory",
  "help.memory.summary": "The assistant remembers your preferences and your team's decisions, and you control everything it keeps.",
  "help.memory.1": "Say in any chat “Remember that I prefer letters dated in the Hijri calendar” and it saves this to “My memory” and tells you; you can undo right away. You'll find everything it remembers under “My memory” in your account menu: edit it, delete it, or clear it all.",
  "help.memory.2": "“My memory” is yours alone: nobody else reads it, not even the platform administrator. What it learns in a chat inside a shared space stays tied to that space, and stops showing if you leave it.",
  "help.memory.3": "The assistant may suggest things it noticed in your messages; they show in “My memory” as suggestions and aren't used until you approve them. Nothing is saved from files or connectors on its own, and never passwords or ID numbers.",
  "help.memory.4": "“Space memory” is on the page of each shared space: the team's decisions, conventions and terms, which the assistant follows in that space's chats. Space managers add them, and members suggest them.",
  "help.memory.5": "For a chat that neither reads nor saves memory, choose “Chat without memory” from the chat menu.",

  // Article: composer
  "help.composer.title": "Attaching, @ mentions and / skills",
  "help.composer.summary": "The + button attaches a file, @ points to a file, space or colleague, and / runs a skill.",
  "help.composer.1": "The + button in the message box: attach a file from your device (Ctrl+U), point to an existing file, or choose a skill.",
  "help.composer.2": "@: type it, then start typing a file or space name to see the list. What you point to shows as a chip above the message box, and the search is limited to it.",
  "help.composer.3": "In a chat inside a shared space, @ also lists the space's members. Whoever you mention gets the text of this message in “Mentions” with a notification, so they know what you're working on; the assistant answers as usual. In a shared chat the mention opens the chat itself; in a private chat only the message text is sent, and the chat and answers stay private to you.",
  "help.composer.4": "/: type it to pick one of your skills — saved instructions you reuse, such as “/minutes” to write meeting minutes in your template.",

  // Article: thinking
  "help.thinking.title": "Thinking level: auto, fast, deep",
  "help.thinking.summary": "“Deep” is more precise for complex questions, and “Fast” suits simple requests.",
  "help.thinking.1": "“Auto” lets the assistant choose: it thinks deeply when the question is complex.",
  "help.thinking.2": "“Fast” is for simple requests: wording, translation, a direct question.",
  "help.thinking.3": "“Deep” is for comparisons, analysis and conclusions drawn from several files. It takes longer, and you see its steps as it works.",
  "help.thinking.4": "Your level may limit what's available to you; that shows in the same menu.",

  // Article: agents
  "help.agents.title": "Agents: who answers my question?",
  "help.agents.summary": "The assistant picks the right agent automatically, and may split a big request across several agents.",
  "help.agents.1": "An agent is a role with its own instructions: “Analysis” for data, “Policies” for rules and regulations, and others your administration adds.",
  "help.agents.2": "You don't need to choose an agent: the assistant reads your request and chooses. If the request is big (like comparing two files and then writing a report), it may spread it across several agents and then combine the result.",

  // Article: spaces
  "help.spaces.title": "Spaces: my space and shared spaces",
  "help.spaces.summary": "My space is private to you, and a shared space belongs to a team.",
  "help.spaces.1": "“My space” is yours alone: your private files and outputs. What the assistant does there happens right away, and you can undo it.",
  "help.spaces.2": "A shared space is for a team or department: shared files, conversation and tasks. What the assistant writes there waits for you to press “Run”.",
  "help.spaces.3": "An “Everyone” space can be read by all employees, such as rules and regulations. A “sensitive” space doesn't let its outputs leave it without its manager's approval.",

  // Article: files
  "help.files.title": "Uploading and searching files",
  "help.files.summary": "Upload PDF, Word, Excel and images; they're read and indexed automatically.",
  "help.files.1": "Upload the file on the space page or from the + button in the chat. Its text is read (even images and scanned files) and indexed so the assistant can search it.",
  "help.files.2": "From the file list: “Ask” opens a chat about the file, and under ⋯ you'll find download, upload a new version, move to another space, and delete.",
  "help.files.3": "The assistant cites the source with a number like [1]; click it to see the quoted text and the page.",

  // Article: outputs
  "help.outputs.title": "Outputs: tables, documents and pages",
  "help.outputs.summary": "What the assistant makes opens in the side panel and is saved as a file.",
  "help.outputs.1": "Documents, tables and charts show in the side panel and are saved as files in the space.",
  "help.outputs.2": "Every table in them comes with a search box and sortable columns automatically.",
  "help.outputs.3": "Download them as Word, PDF, Excel, CSV or a presentation from the download button, or ask for changes in the chat.",
  "help.outputs.4": "You'll find everything the assistant made for you under “My work” in the sidebar: search their titles and content, filter by type or space, and go back to the chat any of them came from.",

  // Article: analysis
  "help.analysis.title": "Data analysis and charts",
  "help.analysis.summary": "The assistant writes code and runs it on your files in an isolated environment.",
  "help.analysis.1": "Ask “Analyze this file” or “Chart employees by department”. The assistant writes Python code and runs it in an isolated environment with no internet, on the files you chose only.",
  "help.analysis.2": "Charts support Arabic automatically. The result is saved as files in the space.",
  "help.analysis.3": "In shared spaces it shows you the run first and waits for “Run”.",

  // Article: sources
  "help.sources.title": "Connectors to external systems",
  "help.sources.summary": "The assistant may answer straight from your organization's systems, such as HR.",
  "help.sources.1": "If your administration has connected a system (a database, an internal system, a search engine or an MCP server), the assistant can read from it directly when your question relates to it, such as “How much leave do I have left?”.",
  "help.sources.2": "It may also make changes there if the administration allows it: some changes are shown to you first and aren't made until you press “Run”, and database changes can be undone.",
  "help.sources.3": "You only reach what the administration has opened to your level and your spaces. Every call is logged.",

  // Article: tasks
  "help.tasks.title": "Tasks",
  "help.tasks.summary": "Create a task for yourself or a colleague in a shared space, and follow it up with the assistant.",
  "help.tasks.1": "From the Tasks page or the “Tasks” tab in a space: write the title, choose one or more assignees, and the due date and priority.",
  "help.tasks.2": "All assignees share the same task: each gets a notification, it shows in “My tasks” for each of them, and any of them can comment, attach and move it to review. The space manager reviews and closes it.",
  "help.tasks.3": "Each task has a status, comments and links to files. “Work on it with the agent” opens a chat just for it, where the assistant knows the task's details.",

  // Article: schedules
  "help.schedules.title": "Scheduled tasks",
  "help.schedules.summary": "A question that repeats automatically: a weekly summary or a monthly report.",
  "help.schedules.1": "From “Scheduled tasks”, pick a template or write your question, and set how often it repeats (daily, weekly, monthly).",
  "help.schedules.2": "The result arrives in a private chat of yours. Any action that writes to a shared space waits for you to press “Run”.",

  // Article: confirm
  "help.confirm.title": "“Run” and undo",
  "help.confirm.summary": "When the assistant acts right away, and when it waits for your approval.",
  "help.confirm.1": "Reading and searching always happen right away.",
  "help.confirm.2": "What it writes in “My space” happens right away, with “Undo” next to it.",
  "help.confirm.3": "What it writes in a shared space (a file, an output, an analysis run) shows as a card waiting for “Run”. You can decline it.",

  // Article: levels
  "help.levels.title": "Your level and usage limits",
  "help.levels.summary": "Your administration decides what's available to you: models, tools and the number of questions per day.",
  "help.levels.1": "Every employee has a level: it sets the model, whether “Deep thinking” is available, the tools and connectors, and the number of questions per day.",
  "help.levels.2": "See your level and what you have left today in your account menu at the bottom of the sidebar. The limit resets at midnight.",

  // Article: privacy
  "help.privacy.title": "Privacy: who sees what?",
  "help.privacy.summary": "Your chats are yours, and files follow space membership.",
  "help.privacy.1": "Your chats are private to you, even a chat you start inside a shared space.",
  "help.privacy.2": "Files are seen only by members of their space. Even the platform administrator can't see the files of a space they're not a member of.",
  "help.privacy.3": "Every important action is recorded in the audit log: who did what, and when.",

  // Article: admin-console
  "help.adminConsole.title": "Administration",
  "help.adminConsole.summary": "All the admin pages in one place.",
  "help.adminConsole.1": "From your account menu → “Administration”. The overview shows what's waiting for you: accounts awaiting activation, agent drafts not yet published, and sources that can't connect.",
  "help.adminConsole.2": "People: employees (activation and roles) and levels (usage limits). Work: spaces. AI: agents, providers and connectors. Oversight: the audit log.",

  // Article: admin-agents
  "help.adminAgents.title": "Creating and publishing an agent",
  "help.adminAgents.summary": "Write when it's used and its instructions, try it, then publish it.",
  "help.adminAgents.1": "“New agent” → write the name, “When to use” (the assistant reads it to choose the agent) and the instructions. Or describe what you want and press “Design” to fill in the fields.",
  "help.adminAgents.2": "Changes are saved as a draft employees don't see. Try it in the “Try it” tab, then “Publish”. Every version is kept and you can publish it again.",

  // Article: admin-providers
  "help.adminProviders.title": "Model providers",
  "help.adminProviders.summary": "Connect a model server and choose the model for each role.",
  "help.adminProviders.1": "Add any OpenAI-compatible server (llama.cpp, vLLM, Ollama, or a hosted service) with its address and key, then “Check” to see its models.",
  "help.adminProviders.2": "Choose a model for each role: the main one for chat and tools, the fast one for light work and the “Basic” level, vision for reading images, and embedding for searching files. Anything you don't choose stays on the server's settings.",
  "help.adminProviders.3": "The embedding model is tested before saving and must match the index size. If you change it, press “Re-index”: searching files stops until it finishes.",

  // Article: admin-sources
  "help.adminSources.title": "Connecting a connector",
  "help.adminSources.summary": "A database, a REST system, a search engine or an MCP server, with a permission for each tool.",
  "help.adminSources.1": "“New connector” → choose the type, describe what it holds (the assistant reads this), and enter the connection string. Give the account in the other system the least permission that's enough.",
  "help.adminSources.2": "“Check” lists the connector's tools and fills in the tables and columns automatically. Each tool has a permission: “Always allowed”, “Needs approval” or “Blocked”, and you can set all the read, change or delete tools at once.",
  "help.adminSources.3": "If the server adds or changes a tool after the last check, it stays blocked until you review it. Choose who the connector is for (all employees or members of spaces), and on the Levels page which levels can reach it.",

  // Article: admin-levels
  "help.adminLevels.title": "Levels and usage limits",
  "help.adminLevels.summary": "Like subscription plans: Basic and Advanced, for each employee.",
  "help.adminLevels.1": "Create levels such as “Basic” (the fast model, 50 questions a day) and “Advanced” (the main model with deep thinking and connectors).",
  "help.adminLevels.2": "The first level becomes the default for anyone without a level. Assign a level to a specific employee from the employee list at the bottom of the page, and see their usage today.",
} satisfies Partial<Record<keyof typeof helpAr, string>>;
