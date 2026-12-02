import { Button, Tag } from "antd";
import { Link } from "react-router";
import { PageTitle } from "../components/shared";
export function Overview() {
  return (
    <>
      <PageTitle
        title="Overview"
        description="Your commerce and gateway operations workspace."
      />
      <div className="metric-strip">
        {[
          "Revenue & MRR",
          "Active subscriptions",
          "Source availability",
          "Usage & executions",
        ].map((label) => (
          <section key={label}>
            <span>{label}</span>
            <strong>Unavailable</strong>
            <small>Aggregate reporting deferred to Task 2.5</small>
          </section>
        ))}
      </div>
      <section className="overview-section surface">
        <div>
          <div className="eyebrow">CATALOG WORKSPACE</div>
          <h2>Start with your categories</h2>
          <p>
            Organize the AI agent ecosystems in your catalog. Categories are
            managed dynamically through the Admin API.
          </p>
          <Link to="/catalog/categories">
            <Button type="primary">Manage categories</Button>
          </Link>
        </div>
        <div className="hierarchy">
          Category<span>Product</span>
          <span>Service Tier</span>
          <span>Plan / Plan Version</span>
        </div>
      </section>
      <div className="overview-bottom">
        <section className="surface">
          <h2>Operational reporting</h2>
          <Tag>Planned · Task 2.5</Tag>
          <p>
            Revenue, subscription totals, source stock and execution trends will
            appear when supported reporting is integrated.
          </p>
        </section>
        <section className="surface">
          <h2>Workspace scope</h2>
          <p>
            Category Management is available. Other modules are marked as
            planned in navigation.
          </p>
          <p className="metadata">
            Subscription usage is operational monitoring.
          </p>
        </section>
      </div>
    </>
  );
}
