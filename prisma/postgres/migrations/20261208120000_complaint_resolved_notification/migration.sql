-- Supervisors are told (in-app only) when their own complaint is resolved.
ALTER TYPE "NotificationType" ADD VALUE 'COMPLAINT_RESOLVED';
