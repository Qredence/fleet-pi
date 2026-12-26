# Fleet Pi Architecture

Generated overview of the current runtime boundaries.

Start with [docs/README.md](README.md) and [docs/quickstart.md](quickstart.md)
if you are new to Fleet Pi. This file is generated reference material.

```mermaid
%%{init: {'theme': 'base', 'themeVariables': { 'primaryColor': '#e1f5fe', 'primaryTextColor': '#01579b', 'primaryBorderColor': '#0288d1', 'lineColor': '#0288d1', 'secondaryColor': '#fff3e0', 'tertiaryColor': '#e8f5e9'}}}%%
graph TD
    subgraph Client["Browser Client"]
        React[React 19 + TanStack Router]
        AgentChat[AgentChat Component]
        InputBar[InputBar Component]
        MessageList[MessageList Component]
        RightPanels[Resources and Workspace Panels]
    end

    subgraph WebApp["apps/web — TanStack Start + Cloudflare Workers"]
        Vite[Vite / Worker Entry]
        API[API Routes]
        ChatRoute[/api/chat]
        HandleChatTurn[handleChatTurn]
        HostedTurn[streamHostedAgentTurn]
        UserPiDurable[UserPiDurable Durable Object]
        HealthRoute[/api/health]
        ModelsRoute[/api/chat/models]
        ResourcesRoute[/api/chat/resources]
        SessionRoute[/api/chat/session]
        ForkRoute[/api/chat/fork]
        WorkspaceRoutes[/api/workspace/*]
        PiServer[Pi Server Module]
        SandboxContext[resolveUserSandboxContext]
        SettingsRoute[/api/chat/settings]
        ProvidersRoute[/api/chat/providers]
        CommandsRoute[/api/chat/commands]
        PlanMode[Agent Plan and Harness modes]
        WorkspaceServer[Workspace Server]
        ResourceCatalog[Workspace Resource Catalog]
        CircuitBreaker[Circuit Breaker]
        Logger[Pino Logger]
        Sanitizer[PII Sanitizer]
    end

    subgraph AgentWorkspace["agent-workspace"]
        Memory[Project Memory]
        Plans[Plans and Backlog]
        Skills[Skills and Evals]
        PiResources[Installed Pi Resources]
        Artifacts[Artifacts and Scratch]
    end

    subgraph ProjectPi[".pi"]
        PiConfig[settings.json]
        PiExtensions[Built-in Pi Extensions]
        PiSkills[Committed Pi Skills]
    end

    subgraph Protocol["packages/pi-protocol — Wire format"]
        ChatTypes[ChatMessage and ChatStreamEvent]
        ZodSchemas[Zod schemas and model patterns]
        ProviderIds[Provider credential IDs]
        OpenUIPrompt[buildOpenUIPrompt]
    end

    subgraph UI["packages/hax-design — Shared UI"]
        FleetPi[fleet-pi shell and panels]
        AgentElements[agent-elements]
        OpenUIRenderer[openui renderer]
        Shadcn[shadcn/base-nova primitives]
        Styles[Tailwind CSS v4]
    end

    subgraph External["External Services"]
        NeonAuth[Neon Managed Auth]
        NeonGateway["Neon AI Gateway /v1 (optional)"]
        NeonPostgres[Neon Postgres pi_* mirror]
        Daytona[Daytona per-user BYOK sandboxes]
    end

    React --> AgentChat
    AgentChat --> InputBar
    AgentChat --> MessageList
    AgentChat --> RightPanels
    React --> Vite
    Vite --> API
    API --> ChatRoute
    API --> HealthRoute
    API --> ModelsRoute
    API --> ResourcesRoute
    API --> SessionRoute
    API --> ForkRoute
    API --> WorkspaceRoutes
    ChatRoute --> HandleChatTurn
    ChatRoute --> HostedTurn
    HostedTurn --> UserPiDurable
    UserPiDurable --> Daytona
    HandleChatTurn --> PiServer
    ChatRoute --> Sanitizer
    ChatRoute --> Logger
    PiServer --> CircuitBreaker
    CircuitBreaker --> NeonGateway
    PiServer --> NeonAuth
    PiServer --> NeonPostgres
    PiServer --> SandboxContext
    SandboxContext --> Daytona
    PiServer --> PlanMode
    PiServer --> PiConfig
    PiServer --> PiExtensions
    PiServer --> PiSkills
    ResourcesRoute --> ResourceCatalog
    WorkspaceRoutes --> SandboxContext
    WorkspaceRoutes --> WorkspaceServer
    ResourceCatalog --> PiResources
    WorkspaceServer --> Memory
    WorkspaceServer --> Plans
    WorkspaceServer --> Skills
    WorkspaceServer --> Artifacts
    AgentChat --> FleetPi
    FleetPi --> AgentElements
    AgentElements --> Shadcn
    AgentElements --> Styles
    AgentElements --> ChatTypes
    PiServer --> ChatTypes
    HandleChatTurn --> ChatTypes
    OpenUIRenderer --> OpenUIPrompt

```
