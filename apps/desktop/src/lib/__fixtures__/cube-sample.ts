/** 由 `resources/office-service/tests/make_cube_fixture.py` 生成，**不要手改**。
 *
 *  `data` 是 sidecar `report_cube.build_cube` 真实吐出的字节（base64 的 gzip），
 *  `cases` 是它 `reduce_component` 在几个报表筛选器选择下、以及几档下钻路径下的输出；
 *  指标卡那几档还带 `spark`——`spark_series` 的输出（T9 的迷你趋势）。
 *  `report-dataset.spec.ts` 拿它同时钉住解码（字节布局）与归并（语义）两件事。
 */
export const CUBE_SAMPLE = {
  "data": "H4sIAAAAAAAA/81Vz08TQRQuoAlHDx48vxOa12R226LsRRIOnsSDcDCwIUt3wQn7o+5uMaTZaDxYDrRoQlMPECIJiaeGW43ExD+GLfTmn2Bmdrrb3+WgiU07b+bNm2++zPve67fZVKoEu6BICN5rw/BBgZvGWViptb5Ury8/AoLrvF1yirYPyjzCtqtRG5S1EtiaZYAC4cGP8PQUEPy9Alt7vkvtbUDQad4HZQ3CSvXq+zEgm4QHdTGp1EENMEYRV9bPW8enreP9BE7XfKMLTCbyfJpIaSKtEKLwL6DwykO92aHeTI93JJP6+V9lIpFhsfIQbyZNcsP5hc3z8LA55r0JeQwI7EfIE0BYAARmCVnoAWofvQ+PGu3y5/bZSQJnF61Nw03gJEJQJgQzhOA8IZglBHOEqIGKUHCp5XEtUB0UKDD6O9Rmc69oAYL3xgQFXq4+n1vvuW4dHkIsJbtomoxWhCElGHkuug7K0ovV5ZW5RyMPyuMP3ppAZhJOJJDwsDkGJJuA6NTzqZ2PcVhgfCqTHMmNe7xW7aJdPhy8UEXYoqZvuM8iZwm2NiRQCMLWhgyKFHT2lxzbdx0zjgDPMA1OigeCVTR9CgGC7lLTjNFEcTPA/gplDaO/VhQ5QMg7VsGxDdv3GEKe3VYCPVIKQUll0rKWNctgjqR99OOrCJaheUU3iuvOXvhp/6bxlZ+5CH/WWrUL1lROyleXrC5Yck7KbMIrJaxetssVEdNsRGKPJtfVMrvGdw1+R4kLOhIyy0tnJfGVTnfHxMgQqJOjMiKqs87yXa+4OeZMrg/5dtFdu7xUPcdl1TziHXXDy4OKXdnQhGOwLyc7ydt3fHEOYkcnF7FjICfJjshNr4PlSPhUBJNa1AeFNaVIqUxbnb8kghLKKvL+Nl5bg8pVAwTP13yaB6UUMBWzskh0O1y1kzU6Sl4TU6INzUjfE8SMIctaNcqYxZwa0c900e9l/w9ZR0LqZ1nQ3J0uNv0toDsX7OqCQ3nzkHtzEgSpVGpqepoNUzNsnLnDh7ti5J9Xi5Glkf3lCvtB+Pciu/hOrH8//T9tSvCbFfaBsPeEvb/4BzYX/3G6CQAA",
  "dataHash": "sha256:df8a0cdb6290f6bf561f874fc059b9554de7d70edc958706f06d998fd3139ff5",
  "rowCount": 6,
  "header": {
    "v": 1,
    "sheet": "订单明细",
    "rowCount": 6,
    "grain": [
      {
        "name": "区域",
        "type": "string",
        "dict": [
          "华东",
          "华北",
          "华南"
        ]
      },
      {
        "name": "订单日期月",
        "type": "date",
        "dict": [
          "2026-01-01T00:00:00",
          "2026-02-01T00:00:00",
          "2026-04-01T00:00:00",
          "2026-03-01T00:00:00"
        ]
      },
      {
        "name": "订单日期日",
        "type": "date",
        "dict": [
          "2026-01-01T00:00:00",
          "2026-02-01T00:00:00",
          "2026-04-10T00:00:00",
          "2026-02-20T00:00:00",
          "2026-03-05T00:00:00"
        ]
      },
      {
        "name": "工号",
        "type": "string",
        "dict": [
          "007",
          "7",
          "008",
          "9",
          "8",
          "009"
        ]
      },
      {
        "name": "销售金额",
        "type": "number",
        "dict": [
          100,
          200,
          300,
          600,
          400,
          500
        ]
      }
    ],
    "prims": [
      {
        "id": "p0",
        "kind": "sum",
        "sql": "SUM(\"销售金额\")",
        "grain": null
      },
      {
        "id": "p1",
        "kind": "count",
        "sql": "COUNT(*)",
        "grain": null
      },
      {
        "id": "p2",
        "kind": "count",
        "sql": "COUNT(\"销售金额\")",
        "grain": null
      },
      {
        "id": "p3",
        "kind": "count",
        "sql": "COUNT(\"订单号\")",
        "grain": null
      },
      {
        "id": "p4",
        "kind": "distinct",
        "sql": null,
        "grain": 3
      },
      {
        "id": "p5",
        "kind": "sum",
        "sql": "SUM(\"数量\")",
        "grain": null
      }
    ],
    "filterGrain": {
      "f_1": 0,
      "f_2": 1
    },
    "filterControl": {
      "f_1": "select",
      "f_2": "multi"
    },
    "drillGrain": {
      "区域": 0,
      "订单日期月": 1,
      "订单日期日": 2
    },
    "components": {
      "c_1": {
        "dims": [
          0,
          1
        ],
        "dimNames": [
          "区域",
          "订单日期月"
        ],
        "measures": [
          "销售金额合计",
          "记录数",
          "均价",
          "单均",
          "工号去重数",
          "差额",
          "差额率"
        ],
        "trees": [
          {
            "prim": "p0"
          },
          {
            "prim": "p1"
          },
          {
            "div": [
              {
                "prim": "p0"
              },
              {
                "prim": "p2"
              }
            ]
          },
          {
            "div": [
              {
                "prim": "p0"
              },
              {
                "prim": "p3"
              }
            ]
          },
          {
            "prim": "p4"
          },
          {
            "sub": [
              {
                "prim": "p0"
              },
              {
                "prim": "p5"
              }
            ]
          },
          {
            "div": [
              {
                "sub": [
                  {
                    "prim": "p0"
                  },
                  {
                    "prim": "p5"
                  }
                ]
              },
              {
                "prim": "p0"
              }
            ]
          }
        ],
        "sort": [
          [
            "销售金额合计",
            "desc"
          ],
          [
            "区域",
            "asc"
          ],
          [
            "订单日期月",
            "asc"
          ],
          [
            "记录数",
            "asc"
          ],
          [
            "均价",
            "asc"
          ],
          [
            "单均",
            "asc"
          ],
          [
            "工号去重数",
            "asc"
          ],
          [
            "差额",
            "asc"
          ],
          [
            "差额率",
            "asc"
          ]
        ],
        "limit": 100,
        "drill": {
          "grain": [
            0,
            1,
            2
          ],
          "names": [
            "区域",
            "订单日期月",
            "订单日期日"
          ]
        },
        "static": {}
      },
      "c_2": {
        "dims": [
          0
        ],
        "dimNames": [
          "区域"
        ],
        "measures": [
          "销售金额合计"
        ],
        "trees": [
          {
            "prim": "p0"
          }
        ],
        "sort": [
          [
            "销售金额合计",
            "asc"
          ],
          [
            "区域",
            "asc"
          ]
        ],
        "limit": 100,
        "static": {
          "4": [
            1,
            2,
            4,
            5
          ]
        }
      },
      "c_3": {
        "dims": [],
        "dimNames": [],
        "measures": [
          "销售金额合计"
        ],
        "trees": [
          {
            "prim": "p0"
          }
        ],
        "sort": [
          [
            "销售金额合计",
            "desc"
          ]
        ],
        "limit": 100,
        "spark": {
          "dims": [
            1
          ],
          "dimNames": [
            "订单日期"
          ],
          "points": 2
        },
        "static": {}
      }
    }
  },
  "cases": [
    {
      "cid": "c_1",
      "selection": {},
      "rows": [
        [
          "华北",
          "2026-04-01T00:00:00",
          600.0,
          1.0,
          600.0,
          600.0,
          1.0,
          594.0,
          0.99
        ],
        [
          "华南",
          "2026-03-01T00:00:00",
          500.0,
          1.0,
          500.0,
          500.0,
          1.0,
          495.0,
          0.99
        ],
        [
          "华南",
          "2026-02-01T00:00:00",
          400.0,
          1.0,
          400.0,
          400.0,
          1.0,
          396.0,
          0.99
        ],
        [
          "华东",
          "2026-01-01T00:00:00",
          300.0,
          2.0,
          150.0,
          150.0,
          2.0,
          297.0,
          0.99
        ],
        [
          "华东",
          "2026-02-01T00:00:00",
          300.0,
          1.0,
          300.0,
          300.0,
          1.0,
          297.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_2",
      "selection": {},
      "rows": [
        [
          "华东",
          500.0
        ],
        [
          "华南",
          900.0
        ]
      ]
    },
    {
      "cid": "c_3",
      "selection": {},
      "rows": [
        [
          2100.0
        ]
      ],
      "spark": [
        [
          "2026-03-01T00:00:00",
          500.0
        ],
        [
          "2026-04-01T00:00:00",
          600.0
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {
        "f_1": "华东"
      },
      "rows": [
        [
          "华东",
          "2026-01-01T00:00:00",
          300.0,
          2.0,
          150.0,
          150.0,
          2.0,
          297.0,
          0.99
        ],
        [
          "华东",
          "2026-02-01T00:00:00",
          300.0,
          1.0,
          300.0,
          300.0,
          1.0,
          297.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_2",
      "selection": {
        "f_1": "华东"
      },
      "rows": [
        [
          "华东",
          500.0
        ]
      ]
    },
    {
      "cid": "c_3",
      "selection": {
        "f_1": "华东"
      },
      "rows": [
        [
          600.0
        ]
      ],
      "spark": [
        [
          "2026-01-01T00:00:00",
          300.0
        ],
        [
          "2026-02-01T00:00:00",
          300.0
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {
        "f_1": []
      },
      "rows": [
        [
          "华北",
          "2026-04-01T00:00:00",
          600.0,
          1.0,
          600.0,
          600.0,
          1.0,
          594.0,
          0.99
        ],
        [
          "华南",
          "2026-03-01T00:00:00",
          500.0,
          1.0,
          500.0,
          500.0,
          1.0,
          495.0,
          0.99
        ],
        [
          "华南",
          "2026-02-01T00:00:00",
          400.0,
          1.0,
          400.0,
          400.0,
          1.0,
          396.0,
          0.99
        ],
        [
          "华东",
          "2026-01-01T00:00:00",
          300.0,
          2.0,
          150.0,
          150.0,
          2.0,
          297.0,
          0.99
        ],
        [
          "华东",
          "2026-02-01T00:00:00",
          300.0,
          1.0,
          300.0,
          300.0,
          1.0,
          297.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_2",
      "selection": {
        "f_1": []
      },
      "rows": [
        [
          "华东",
          500.0
        ],
        [
          "华南",
          900.0
        ]
      ]
    },
    {
      "cid": "c_3",
      "selection": {
        "f_1": []
      },
      "rows": [
        [
          2100.0
        ]
      ],
      "spark": [
        [
          "2026-03-01T00:00:00",
          500.0
        ],
        [
          "2026-04-01T00:00:00",
          600.0
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {
        "f_2": [
          "2026-01-01T00:00:00",
          "2026-02-01T00:00:00"
        ]
      },
      "rows": [
        [
          "华南",
          "2026-02-01T00:00:00",
          400.0,
          1.0,
          400.0,
          400.0,
          1.0,
          396.0,
          0.99
        ],
        [
          "华东",
          "2026-01-01T00:00:00",
          300.0,
          2.0,
          150.0,
          150.0,
          2.0,
          297.0,
          0.99
        ],
        [
          "华东",
          "2026-02-01T00:00:00",
          300.0,
          1.0,
          300.0,
          300.0,
          1.0,
          297.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_2",
      "selection": {
        "f_2": [
          "2026-01-01T00:00:00",
          "2026-02-01T00:00:00"
        ]
      },
      "rows": [
        [
          "华南",
          400.0
        ],
        [
          "华东",
          500.0
        ]
      ]
    },
    {
      "cid": "c_3",
      "selection": {
        "f_2": [
          "2026-01-01T00:00:00",
          "2026-02-01T00:00:00"
        ]
      },
      "rows": [
        [
          1000.0
        ]
      ],
      "spark": [
        [
          "2026-01-01T00:00:00",
          300.0
        ],
        [
          "2026-02-01T00:00:00",
          700.0
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {
        "f_1": [
          "华东",
          "华南"
        ],
        "f_2": [
          "2026-01-01T00:00:00",
          "2026-02-01T00:00:00"
        ]
      },
      "rows": [
        [
          "华南",
          "2026-02-01T00:00:00",
          400.0,
          1.0,
          400.0,
          400.0,
          1.0,
          396.0,
          0.99
        ],
        [
          "华东",
          "2026-01-01T00:00:00",
          300.0,
          2.0,
          150.0,
          150.0,
          2.0,
          297.0,
          0.99
        ],
        [
          "华东",
          "2026-02-01T00:00:00",
          300.0,
          1.0,
          300.0,
          300.0,
          1.0,
          297.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_2",
      "selection": {
        "f_1": [
          "华东",
          "华南"
        ],
        "f_2": [
          "2026-01-01T00:00:00",
          "2026-02-01T00:00:00"
        ]
      },
      "rows": [
        [
          "华南",
          400.0
        ],
        [
          "华东",
          500.0
        ]
      ]
    },
    {
      "cid": "c_3",
      "selection": {
        "f_1": [
          "华东",
          "华南"
        ],
        "f_2": [
          "2026-01-01T00:00:00",
          "2026-02-01T00:00:00"
        ]
      },
      "rows": [
        [
          1000.0
        ]
      ],
      "spark": [
        [
          "2026-01-01T00:00:00",
          300.0
        ],
        [
          "2026-02-01T00:00:00",
          700.0
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {},
      "drill": {
        "depth": 0,
        "steps": []
      },
      "rows": [
        [
          "华北",
          "2026-04-01T00:00:00",
          600.0,
          1.0,
          600.0,
          600.0,
          1.0,
          594.0,
          0.99
        ],
        [
          "华南",
          "2026-03-01T00:00:00",
          500.0,
          1.0,
          500.0,
          500.0,
          1.0,
          495.0,
          0.99
        ],
        [
          "华南",
          "2026-02-01T00:00:00",
          400.0,
          1.0,
          400.0,
          400.0,
          1.0,
          396.0,
          0.99
        ],
        [
          "华东",
          "2026-01-01T00:00:00",
          300.0,
          2.0,
          150.0,
          150.0,
          2.0,
          297.0,
          0.99
        ],
        [
          "华东",
          "2026-02-01T00:00:00",
          300.0,
          1.0,
          300.0,
          300.0,
          1.0,
          297.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {},
      "drill": {
        "depth": 1,
        "steps": [
          {
            "dimension": "区域",
            "value": "华北"
          }
        ]
      },
      "rows": [
        [
          "2026-04-01T00:00:00",
          "2026-04-10T00:00:00",
          600.0,
          1.0,
          600.0,
          600.0,
          1.0,
          594.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {
        "f_1": "华北"
      },
      "drill": {
        "depth": 1,
        "steps": [
          {
            "dimension": "区域",
            "value": "华北"
          }
        ]
      },
      "rows": [
        [
          "2026-04-01T00:00:00",
          "2026-04-10T00:00:00",
          600.0,
          1.0,
          600.0,
          600.0,
          1.0,
          594.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {},
      "drill": {
        "depth": 2,
        "steps": [
          {
            "dimension": "区域",
            "value": "华北"
          },
          {
            "dimension": "订单日期月",
            "value": "2026-04-01T00:00:00"
          }
        ]
      },
      "rows": [
        [
          "2026-04-10T00:00:00",
          600.0,
          1.0,
          600.0,
          600.0,
          1.0,
          594.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {},
      "drill": {
        "depth": 1,
        "steps": [
          {
            "dimension": "区域",
            "value": "华北"
          }
        ],
        "take": 0
      },
      "rows": [
        [
          600.0,
          1.0,
          600.0,
          600.0,
          1.0,
          594.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {},
      "drill": {
        "depth": 1,
        "steps": [
          {
            "dimension": "区域",
            "value": "华北"
          }
        ],
        "take": 1
      },
      "rows": [
        [
          "2026-04-01T00:00:00",
          600.0,
          1.0,
          600.0,
          600.0,
          1.0,
          594.0,
          0.99
        ]
      ]
    },
    {
      "cid": "c_1",
      "selection": {},
      "drill": {
        "depth": 2,
        "steps": [
          {
            "dimension": "区域",
            "value": "华北"
          },
          {
            "dimension": "订单日期月",
            "value": "这个日期不存在"
          }
        ]
      },
      "rows": []
    },
    {
      "cid": "c_2",
      "selection": {},
      "drill": {
        "depth": 0,
        "steps": []
      },
      "rows": [
        [
          "华东",
          500.0
        ],
        [
          "华南",
          900.0
        ]
      ]
    },
    {
      "cid": "c_2",
      "selection": {},
      "drill": {
        "depth": 0,
        "steps": [
          {
            "dimension": "区域",
            "value": "华北"
          }
        ]
      },
      "rows": []
    },
    {
      "cid": "c_2",
      "selection": {},
      "drill": {
        "depth": 0,
        "steps": [
          {
            "dimension": "订单日期月",
            "value": "2026-04-01T00:00:00"
          }
        ]
      },
      "rows": []
    },
    {
      "cid": "c_2",
      "selection": {},
      "drill": {
        "depth": 0,
        "steps": [
          {
            "dimension": "区域",
            "value": "华北"
          },
          {
            "dimension": "订单日期月",
            "value": "2026-04-01T00:00:00"
          }
        ]
      },
      "rows": []
    },
    {
      "cid": "c_2",
      "selection": {},
      "drill": {
        "depth": 0,
        "steps": [
          {
            "dimension": "这个层名不存在",
            "value": "华北"
          }
        ]
      },
      "rows": [
        [
          "华东",
          500.0
        ],
        [
          "华南",
          900.0
        ]
      ]
    }
  ]
} as const
