CREATE INDEX "conversations_tenant_closed_idx" ON "conversations" USING btree ("tenant_id","closed_at") WHERE "conversations"."closed_at" is not null;--> statement-breakpoint
CREATE INDEX "escalations_tenant_created_idx" ON "escalations" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "leads_tenant_created_idx" ON "leads" USING btree ("tenant_id","created_at");