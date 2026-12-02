ALTER TABLE "product" ADD COLUMN "plu" varchar(40);--> statement-breakpoint
ALTER TABLE "product" ADD CONSTRAINT "product_plu_unique" UNIQUE("plu");--> statement-breakpoint
