# PayLink UML diagrams (PlantUML)

| File | Diagram |
|---|---|
| `01-use-case-customer-agent.puml` | Use cases: customer and agent |
| `02-use-case-staff-system.puml` | Use cases: admin, support, scheduler, billers |
| `03-user-story-map.puml` | The 32 user stories by area, coloured by MoSCoW priority |
| `04-activity-pay-bill.puml` | Activity with swimlanes: pay a bill (US-11) |
| `05-sequence-pay-bill.puml` | Sequence: pay an ElectroCo bill (confirm / refuse / timeout) |
| `06-sequence-topupnet-callback.puml` | Sequence: TopUpNet callback sent twice (HC-6) |
| `07-state-payment.puml` | State machine: payment life cycle |
| `08-component-modules.puml` | Component diagram: planned modules |
| `09-class-domain.puml` | Conceptual domain class diagram |
| `10-deployment.puml` | Deployment: docker compose and GitHub Actions |

`_style.iuml` holds the shared colours. Rendered images go in `images/`.

## Render

```bash
java -jar plantuml.jar -tpng -o images docs/design/uml/[0-9]*.puml
java -jar plantuml.jar -tsvg -o images docs/design/uml/[0-9]*.puml
```

Diagrams that need a graph layout use `!pragma layout smetana`, so Graphviz is not required.
