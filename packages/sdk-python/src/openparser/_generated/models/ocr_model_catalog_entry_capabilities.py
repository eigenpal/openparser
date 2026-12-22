from __future__ import annotations

from collections.abc import Mapping
from typing import Any, TypeVar, BinaryIO, TextIO, TYPE_CHECKING, Generator

from attrs import define as _attrs_define
from attrs import field as _attrs_field

from ..types import UNSET, Unset

from ..types import UNSET, Unset
from typing import cast

if TYPE_CHECKING:
  from ..models.ocr_model_catalog_entry_capabilities_options import OcrModelCatalogEntryCapabilitiesOptions





T = TypeVar("T", bound="OcrModelCatalogEntryCapabilities")



@_attrs_define
class OcrModelCatalogEntryCapabilities:
    """
        Attributes:
            parse (bool):
            extract_source (bool):
            markdown (bool):
            regions (bool):
            options (OcrModelCatalogEntryCapabilitiesOptions):
            tables (bool | Unset): True when parse output can contain structured `table` elements (rows,
                columns and cells); false when this model never returns them. Hosts that predate this
                field omit it, so treat a missing value as unknown, not as false.
     """

    parse: bool
    extract_source: bool
    markdown: bool
    regions: bool
    options: OcrModelCatalogEntryCapabilitiesOptions
    tables: bool | Unset = UNSET





    def to_dict(self) -> dict[str, Any]:
        from ..models.ocr_model_catalog_entry_capabilities_options import OcrModelCatalogEntryCapabilitiesOptions # noqa: PLC0415
        parse = self.parse

        extract_source = self.extract_source

        markdown = self.markdown

        regions = self.regions

        options = self.options.to_dict()

        tables = self.tables


        field_dict: dict[str, Any] = {}

        field_dict.update({
            "parse": parse,
            "extract_source": extract_source,
            "markdown": markdown,
            "regions": regions,
            "options": options,
        })
        if tables is not UNSET:
            field_dict["tables"] = tables

        return field_dict



    @classmethod
    def from_dict(cls: type[T], src_dict: Mapping[str, Any]) -> T:
        from ..models.ocr_model_catalog_entry_capabilities_options import OcrModelCatalogEntryCapabilitiesOptions # noqa: PLC0415
        d = dict(src_dict)
        parse = d.pop("parse")

        extract_source = d.pop("extract_source")

        markdown = d.pop("markdown")

        regions = d.pop("regions")

        options = OcrModelCatalogEntryCapabilitiesOptions.from_dict(d.pop("options"))




        tables = d.pop("tables", UNSET)

        ocr_model_catalog_entry_capabilities = cls(
            parse=parse,
            extract_source=extract_source,
            markdown=markdown,
            regions=regions,
            options=options,
            tables=tables,
        )

        return ocr_model_catalog_entry_capabilities
