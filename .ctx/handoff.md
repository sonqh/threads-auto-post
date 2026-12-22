# Handoff
change: deliver-studio-without-polling
current: none
base: 2026-12-22T14:09:40.447Z
as_of: 2026-12-22T14:15:36.292Z
done:
- deliver-studio-without-polling/3.3
reopened:
open_questions:
- Q2 archive improve-publishing-and-content? (task improve-publishing-and-content, 2026-11-29)
resolved:
- Q1 plan ready for improve-publishing-and-content. Approve to start the tasks? (task improve-publishing-and-content, 2026-11-29) answer: Son approved the implementation of the publishing and content improvements and all UI/UX findings.
- Q3 plan ready for deliver-studio-without-polling. Approve to start the tasks? (task deliver-studio-without-polling, 2026-12-20) answer: Son approved the plan and requested baseline-first implementation with one local commit per completed task.
next: deliver-studio-without-polling/4.1  Update Compose, PM2, startup checks and scheduler configuration. Use a one-member replica set for the local deployment, which holds no production data. Remove old timer startup and obsolete producers. Rehearse isolated cutover, rollback, legacy jobs and dependency restarts with a fake adapter. Assert that only one scheduler generation can send.
evidence: 21 task(s), 21 command, 0 manual
