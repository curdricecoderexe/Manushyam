const express = require("express");
const ctrl = require("../Controller/securityController");
const blue = require("../Controller/blueTeamController");
const { validate } = require("../Middleware/validate");
const { requireAuth, requireRole } = require("../Middleware/auth");
const { limiters } = require("../Middleware/rateLimit");
const { schemas } = require("../Validators/security");

// Security center (admin only): events, IP intelligence, user activity, IP rules and settings.
function securityRoutes() {
  const router = express.Router();
  const admin = [requireAuth, requireRole("admin")];
  const write = limiters.write();
  const byId = validate({ params: schemas.idParam });

  router.get("/overview", ...admin, validate({ query: schemas.overviewQuery }), ctrl.overview);
  router.get("/events", ...admin, validate({ query: schemas.eventQuery }), ctrl.listEvents);
  router.get("/events.csv", ...admin, validate({ query: schemas.exportQuery }), ctrl.exportEvents);
  router.get("/ip", ...admin, validate({ query: schemas.ipQuery }), ctrl.ipReport);
  router.get("/users/:id", ...admin, byId, ctrl.userActivity);
  router.post("/users/:id/logout", ...admin, write, byId, ctrl.forceLogout);
  router.post("/users/:id/unlock", ...admin, write, byId, ctrl.unlockUser);
  router.get("/rules", ...admin, validate({ query: schemas.rulesQuery }), ctrl.listRules);
  router.post("/rules", ...admin, write, validate({ body: schemas.ruleCreate }), ctrl.createRule);
  router.delete("/rules/:id", ...admin, write, byId, ctrl.deleteRule);
  router.get("/settings", ...admin, ctrl.getSettings);
  router.put("/settings", ...admin, write, validate({ body: schemas.settingsUpdate }), ctrl.updateSettings);

  // Blue-team operations: SOC overview, incidents & response, detections, posture, threat intel.
  const incident = validate({ params: schemas.idParam });
  router.get("/soc", ...admin, validate({ query: schemas.socQuery }), blue.soc);
  router.get("/incidents", ...admin, validate({ query: schemas.incidentQuery }), blue.listIncidents);
  router.post("/incidents", ...admin, write, validate({ body: schemas.incidentCreate }), blue.createIncident);
  router.get("/incidents/:id", ...admin, incident, blue.getIncident);
  router.patch("/incidents/:id", ...admin, write, incident, validate({ body: schemas.incidentUpdate }), blue.updateIncident);
  router.post("/incidents/:id/notes", ...admin, write, incident, validate({ body: schemas.incidentNote }), blue.addNote);
  router.post("/incidents/:id/actions", ...admin, write, incident, validate({ body: schemas.incidentAction }), blue.runAction);
  router.get("/detections", ...admin, blue.listDetections);
  router.post("/detections/run", ...admin, write, blue.runNow);
  router.patch("/detections/:rule", ...admin, write, validate({ params: schemas.ruleParam, body: schemas.detectionUpdate }), blue.updateDetection);
  router.get("/posture", ...admin, blue.posture);
  router.get("/iocs", ...admin, validate({ query: schemas.iocQuery }), blue.iocs);

  return router;
}

module.exports = { securityRoutes };
