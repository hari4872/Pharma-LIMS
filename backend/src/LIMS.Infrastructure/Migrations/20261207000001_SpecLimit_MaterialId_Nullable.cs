using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace LIMS.Infrastructure.Migrations
{
    public partial class SpecLimit_MaterialId_Nullable : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "fk_spec_limits_materials_material_id",
                table: "spec_limits");

            migrationBuilder.AlterColumn<int>(
                name: "MaterialId",
                table: "spec_limits",
                type: "integer",
                nullable: true,
                oldClrType: typeof(int),
                oldType: "integer");

            migrationBuilder.AddForeignKey(
                name: "fk_spec_limits_materials_material_id",
                table: "spec_limits",
                column: "MaterialId",
                principalTable: "materials",
                principalColumn: "MaterialId",
                onDelete: ReferentialAction.SetNull);
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "fk_spec_limits_materials_material_id",
                table: "spec_limits");

            migrationBuilder.AlterColumn<int>(
                name: "MaterialId",
                table: "spec_limits",
                type: "integer",
                nullable: false,
                defaultValue: 0,
                oldClrType: typeof(int),
                oldNullable: true,
                oldType: "integer");

            migrationBuilder.AddForeignKey(
                name: "fk_spec_limits_materials_material_id",
                table: "spec_limits",
                column: "MaterialId",
                principalTable: "materials",
                principalColumn: "MaterialId",
                onDelete: ReferentialAction.Restrict);
        }
    }
}
