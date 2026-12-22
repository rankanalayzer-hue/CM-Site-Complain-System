import Link from "next/link";

export default function ComplaintNotFound() {
  return (
    <div className="card" data-testid="complaint-denied">
      <h1>Complaint not available</h1>
      <p className="muted">
        This complaint does not exist, or it belongs to a site you do not have access to.
      </p>
      <Link className="btn secondary" href="/">
        Go to my dashboard
      </Link>
    </div>
  );
}
